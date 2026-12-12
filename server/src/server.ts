/*
 * The Pebble language server. Every answer comes from the compiler: `Compiler.check()` on the
 * file asked about (it goes past errors, so incomplete text is typed too), its type map and its
 * symbol index. See `workspace.ts` for when a file is checked again.
 */
import * as path from 'path';
import {
	createConnection, ProposedFeatures, TextDocuments, TextDocumentSyncKind, CodeActionKind,
	DiagnosticSeverity, FileChangeType, ResponseError, type Diagnostic, type InitializeResult,
} from 'vscode-languageserver/node.js';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { Compiler, formatProfileReport } from '@harmoniclabs/pebble';
import { DiagnosticsPublisher } from './diagnostics.js';
import { hover } from './hover.js';
import { definition, highlights, prepareRename, references, rename } from './navigation.js';
import { completion, signatureHelp } from './completion.js';
import { documentSymbols, semanticTokens, semanticTokensLegend, workspaceSymbols } from './outline.js';
import { importActions } from './codeActions.js';
import { lineIndexOf } from './positions.js';
import { projectCompilerOptions, projectRootOf } from './project.js';
import { testFailureDiagnostics } from './testDiagnostics.js';
import { fileOf, Workspace } from './workspace.js';

/** runs a file's tests; its failures become diagnostics where they failed (sourcemaps) */
const RUN_TESTS_COMMAND = 'pebble.server.runTests';
/** profiles one test of a file (CPU, memory, fee, hot lines, script size) */
const PROFILE_TEST_COMMAND = 'pebble.server.profileTest';
/** a change is checked once typing pauses this long */
const CHECK_DELAY_MS = 150;

const connection = createConnection( ProposedFeatures.all );
const documents = new TextDocuments( TextDocument );
const workspace = new Workspace( documents );
const publisher = new DiagnosticsPublisher( workspace, ( uri, diagnostics ) => connection.sendDiagnostics({ uri, diagnostics }) );

connection.onInitialize( (): InitializeResult => ({
	capabilities: {
		textDocumentSync: TextDocumentSyncKind.Incremental,
		hoverProvider: true,
		definitionProvider: true,
		referencesProvider: true,
		documentHighlightProvider: true,
		renameProvider: { prepareProvider: true },
		completionProvider: { triggerCharacters: [ '.', '{', ':' ] },
		signatureHelpProvider: { triggerCharacters: [ '(', ',' ] },
		documentSymbolProvider: true,
		workspaceSymbolProvider: true,
		codeActionProvider: { codeActionKinds: [ CodeActionKind.QuickFix ] },
		semanticTokensProvider: { legend: semanticTokensLegend, full: true },
		executeCommandProvider: { commands: [ RUN_TESTS_COMMAND, PROFILE_TEST_COMMAND ] },
	},
}) );

// --- checks and diagnostics ---

const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** checks the open file `file` once typing pauses, and publishes its diagnostics */
function scheduleCheck( file: string ): void
{
	clearTimeout( timers.get( file ) );
	timers.set( file, setTimeout( () => {
		timers.delete( file );
		void checkOpen( file );
	}, CHECK_DELAY_MS ) );
}

async function checkOpen( file: string ): Promise<void>
{
	if( !workspace.document( file ) ) return;
	try {
		const check = await workspace.check( file );
		// changed while it ran: the check scheduled by that change publishes
		if( workspace.cached( file ) === check && workspace.document( file ) ) publisher.update( check );
	} catch( error ) {
		connection.console.error( `checking ${file}: ${error instanceof Error ? error.stack : error}` );
	}
}

/** `file` changed: it, and the open files whose checks read it, are checked again */
function changed( file: string ): void
{
	for( const entry of new Set([ file, ...workspace.readersOf( file ) ]) )
		if( workspace.document( entry ) ) scheduleCheck( entry );
}

documents.onDidChangeContent( event => {
	const file = fileOf( event.document.uri );
	if( !file ) return;
	// the last test run's positions no longer match the text
	publisher.clearTests( file );
	changed( file );
});

documents.onDidClose( event => {
	const file = fileOf( event.document.uri );
	if( !file ) return;
	clearTimeout( timers.get( file ) );
	timers.delete( file );
	publisher.remove( file );
	// the files importing it read it from the disk now
	changed( file );
});

connection.onDidChangeWatchedFiles( params => {
	for( const change of params.changes )
	{
		const file = fileOf( change.uri );
		if( !file ) continue;
		if( change.type !== FileChangeType.Changed ) workspace.forgetProjects();
		changed( file );
	}
});

// --- requests ---

/** the file and offset of a position in a request; undefined for documents that are not files */
function at( uri: string, position: { line: number, character: number } ): { file: string, offset: number } | undefined
{
	const file = fileOf( uri );
	if( !file ) return undefined;
	const document = documents.get( uri );
	const offset = document ? document.offsetAt( position ) : lineIndexOf( workspace.textOf( file ) ?? '' ).offsetAt( position );
	return { file, offset };
}

/** runs a request, logging what fails: a failing request answers `fallback` */
async function answer<T>( what: string, fallback: T, run: () => Promise<T> ): Promise<T>
{
	try { return await run(); }
	catch( error ) {
		if( error instanceof ResponseError ) throw error;
		connection.console.error( `${what}: ${error instanceof Error ? error.stack : error}` );
		return fallback;
	}
}

connection.onHover( p => answer( 'hover', null, async () => {
	const pos = at( p.textDocument.uri, p.position );
	return pos ? hover( workspace, pos.file, pos.offset ) : null;
}) );

connection.onDefinition( p => answer( 'definition', null, async () => {
	const pos = at( p.textDocument.uri, p.position );
	return pos ? definition( workspace, pos.file, pos.offset ) : null;
}) );

connection.onReferences( p => answer( 'references', [], async () => {
	const pos = at( p.textDocument.uri, p.position );
	return pos ? references( workspace, pos.file, pos.offset, p.context.includeDeclaration ) : [];
}) );

connection.onDocumentHighlight( p => answer( 'highlight', [], async () => {
	const pos = at( p.textDocument.uri, p.position );
	return pos ? highlights( workspace, pos.file, pos.offset ) : [];
}) );

connection.onPrepareRename( p => answer( 'prepare rename', null, async () => {
	const pos = at( p.textDocument.uri, p.position );
	return ( pos && await prepareRename( workspace, pos.file, pos.offset ) ) ?? null;
}) );

connection.onRenameRequest( p => answer( 'rename', null, async () => {
	const pos = at( p.textDocument.uri, p.position );
	return pos ? rename( workspace, pos.file, pos.offset, p.newName ) : null;
}) );

connection.onCompletion( p => answer( 'completion', [], async () => {
	const pos = at( p.textDocument.uri, p.position );
	return pos ? completion( workspace, pos.file, pos.offset ) : [];
}) );

connection.onSignatureHelp( p => answer( 'signature help', null, async () => {
	const pos = at( p.textDocument.uri, p.position );
	return pos ? signatureHelp( workspace, pos.file, pos.offset ) : null;
}) );

connection.onDocumentSymbol( p => answer( 'document symbols', [], async () => {
	const file = fileOf( p.textDocument.uri );
	return file ? documentSymbols( workspace, file ) : [];
}) );

connection.onWorkspaceSymbol( p => answer( 'workspace symbols', [], async () => {
	const open = documents.all().map( d => fileOf( d.uri ) ).filter( ( f ): f is string => f !== undefined );
	return workspaceSymbols( workspace, open, p.query );
}) );

connection.onCodeAction( p => answer( 'code actions', [], async () => {
	const file = fileOf( p.textDocument.uri );
	return file ? importActions( workspace, file, p.context.diagnostics ) : [];
}) );

connection.languages.semanticTokens.on( p => answer( 'semantic tokens', { data: [] }, async () => {
	const file = fileOf( p.textDocument.uri );
	return file ? semanticTokens( workspace, file ) : { data: [] };
}) );

// --- tests ---

connection.onExecuteCommand( async params => {
	if( params.command === RUN_TESTS_COMMAND ) {
		const uri = params.arguments?.[0];
		if( typeof uri !== 'string' ) {
			return { error: 'expected the uri of a .pebble file' };
		}
		return runTests( uri );
	}
	if( params.command === PROFILE_TEST_COMMAND ) {
		const uri = params.arguments?.[0];
		const name = params.arguments?.[1];
		if( typeof uri !== 'string' || typeof name !== 'string' || name.length === 0 ) {
			return { error: 'expected the uri of a .pebble file and a test name' };
		}
		return profileTest( uri, name );
	}
	return undefined;
});

/**
 * Runs the tests of the file at `uri` and publishes a diagnostic for each failing test where
 * it failed, with the open calls as related information.
 */
async function runTests( uri: string ): Promise<{ passed: number; failed: number; skipped: number } | { error: string }>
{
	const file = fileOf( uri );
	if( !file ) {
		return { error: 'not a file: ' + uri };
	}
	const root = projectRootOf( file ) + path.sep;
	let results;
	try {
		const compiler = new Compiler( workspace.compilerIo(), { ...projectCompilerOptions( file ), silent: true } );
		results = await compiler.test({ entry: file, root });
	} catch( error ) {
		return { error: error instanceof Error ? error.message : String( error ) };
	}

	const byFile = new Map<string, Diagnostic[]>();
	for( const d of testFailureDiagnostics( results, root ) )
	{
		const target = fileOf( d.uri );
		if( !target ) continue;
		const diagnostic: Diagnostic = {
			range: d.range,
			severity: DiagnosticSeverity.Error,
			source: 'pebble test',
			message: d.message,
			relatedInformation: d.related.map( r => ({ location: { uri: r.uri, range: r.range }, message: r.message }) ),
		};
		byFile.set( target, [ ...( byFile.get( target ) ?? [] ), diagnostic ] );
	}
	publisher.setTests( byFile );

	const failed = results.filter( r => !r.passed && !r.skippedReason ).length;
	const skipped = results.filter( r => r.skippedReason ).length;
	return { passed: results.length - failed - skipped, failed, skipped };
}

/**
 * Profiles one test of the file at `uri` using streaming CEK hooks and returns a formatted
 * execution-budget and script-size report.
 */
async function profileTest( uri: string, name: string ): Promise<{
	text: string;
	passed: boolean;
	cpu: number;
	mem: number;
	scriptBytes: number;
} | { error: string }>
{
	const file = fileOf( uri );
	if( !file ) {
		return { error: 'not a file: ' + uri };
	}
	const root = projectRootOf( file ) + path.sep;
	try {
		const compiler = new Compiler( workspace.compilerIo(), { ...projectCompilerOptions( file ), root, entry: file, silent: true } );
		const { report } = await compiler.profileTest({ entry: file, root, name });
		return {
			text: formatProfileReport( report ),
			passed: report.summary.passed,
			cpu: report.summary.cpu,
			mem: report.summary.mem,
			scriptBytes: report.summary.scriptBytes,
		};
	} catch( error ) {
		return { error: error instanceof Error ? error.message : String( error ) };
	}
}

documents.listen( connection );
connection.listen();
