import * as path from 'path';
import { Diagnostic, DiagnosticSeverity, DiagnosticRelatedInformation, Location, Range } from 'vscode-languageserver';
import { tokenize, Token } from '@harmoniclabs/pebble';
import type { CheckResult } from '@harmoniclabs/pebble';
import { lineIndexOf, lspRange } from './positions.js';
import { uriOf, type FileCheck, type Workspace } from './workspace.js';

type CompilerDiagnostic = CheckResult['diagnostics'][number];

function severityOf( category: number ): DiagnosticSeverity
{
	switch( category ) {
		case 3: return DiagnosticSeverity.Error;
		case 2: return DiagnosticSeverity.Warning;
		case 1: return DiagnosticSeverity.Information;
		case 0: return DiagnosticSeverity.Hint;
		default: return DiagnosticSeverity.Error;
	}
}

/** the file a compiler diagnostic is in: its range's, else the checked entry */
function fileOfDiagnostic( d: CompilerDiagnostic, entry: string ): string
{
	return d.range?.source?.absoluteProjPath || entry;
}

function toLsp( d: CompilerDiagnostic ): Diagnostic
{
	return {
		// without a range: at the start of the file
		range: d.range ? lspRange( d.range ) : Range.create( 0, 0, 0, 0 ),
		severity: severityOf( d.category ),
		code: d.code,
		source: 'pebble',
		message: d.message,
	};
}

/** the diagnostics of a check, by the file each is in */
export function diagnosticsByFile( check: FileCheck ): Map<string, Diagnostic[]>
{
	const byFile = new Map<string, Diagnostic[]>();
	for( const d of check.result.diagnostics )
	{
		const file = fileOfDiagnostic( d, check.entry );
		const list = byFile.get( file );
		if( list ) list.push( toLsp( d ) );
		else byFile.set( file, [ toLsp( d ) ] );
	}
	return byFile;
}

/**
 * One diagnostic on each import of `check.entry` whose file has errors, with the first of them
 * as related information: an imported file that is not open shows its errors only there.
 */
export function importSummaries( check: FileCheck, text: string, byFile: Map<string, Diagnostic[]> ): Diagnostic[]
{
	const summaries: Diagnostic[] = [];
	const tokens = tokenize( text );
	const index = lineIndexOf( text );
	for( let i = 0; i + 1 < tokens.length; i++ )
	{
		if( tokens[i].kind !== Token.From || tokens[ i + 1 ].kind !== Token.StringLiteral ) continue;
		const literal = tokens[ i + 1 ];
		const spec = text.slice( literal.start + 1, literal.end - 1 );
		const target = resolveImport( check.entry, spec );
		const errors = ( byFile.get( target ) ?? [] ).filter( d => d.severity === DiagnosticSeverity.Error );
		if( target === check.entry || errors.length === 0 ) continue;
		summaries.push({
			range: index.range( literal.start, literal.end ),
			severity: DiagnosticSeverity.Error,
			source: 'pebble',
			message: errors.length === 1 ? `'${spec}' has an error.` : `'${spec}' has ${errors.length} errors.`,
			relatedInformation: errors.slice( 0, 3 ).map( e =>
				DiagnosticRelatedInformation.create( Location.create( uriOf( target ), e.range ), e.message )
			),
		});
	}
	return summaries;
}

/** the file an import path names, from `importer` (the compiler adds `.pebble` when missing) */
export function resolveImport( importer: string, spec: string ): string
{
	const resolved = path.resolve( path.dirname( importer ), spec );
	return resolved.endsWith( '.pebble' ) ? resolved : resolved + '.pebble';
}

/**
 * Publishes diagnostics: a file open in the editor gets those of its own check; a file that is
 * not open, those of the first open file whose check read it; both get the last test run's.
 * Diagnostics are only pushed: a client also pulling them would show each twice.
 */
export class DiagnosticsPublisher
{
	/** the open files' diagnostics, by the file each is in */
	private readonly byEntry = new Map<string, Map<string, Diagnostic[]>>();
	/** the last test run's diagnostics, by file */
	private readonly tests = new Map<string, Diagnostic[]>();
	/** what was sent, by file */
	private readonly sent = new Map<string, string>();

	constructor(
		private readonly workspace: Workspace,
		private readonly send: ( uri: string, diagnostics: Diagnostic[] ) => void
	) {}

	/** `check` is the open file `check.entry`'s */
	update( check: FileCheck ): void
	{
		const byFile = diagnosticsByFile( check );
		// published even without any: a check of an open file clears what it showed before
		if( !byFile.has( check.entry ) ) byFile.set( check.entry, [] );
		const text = this.workspace.textOf( check.entry );
		if( text !== undefined )
		{
			const summaries = importSummaries( check, text, byFile );
			if( summaries.length > 0 ) byFile.set( check.entry, [ ...( byFile.get( check.entry ) ?? [] ), ...summaries ] );
		}
		this.byEntry.set( check.entry, byFile );
		this.publish();
	}

	/** `entry` was closed */
	remove( entry: string ): void
	{
		this.byEntry.delete( entry );
		this.publish();
	}

	/** the diagnostics of the last test run, replacing the previous ones */
	setTests( byFile: Map<string, Diagnostic[]> ): void
	{
		this.tests.clear();
		for( const [ file, ds ] of byFile ) this.tests.set( file, ds );
		this.publish();
	}

	/** the test diagnostics of `file` no longer match its text */
	clearTests( file: string ): void
	{
		if( this.tests.delete( file ) ) this.publish();
	}

	private publish(): void
	{
		const files = new Set<string>([ ...this.sent.keys(), ...this.tests.keys() ]);
		for( const byFile of this.byEntry.values() ) for( const file of byFile.keys() ) files.add( file );
		for( const file of files )
		{
			const own = this.byEntry.get( file );
			let compiled = own?.get( file );
			if( !own ) for( const byFile of this.byEntry.values() )
			{
				compiled = byFile.get( file );
				if( compiled ) break;
			}
			const diagnostics = [ ...( compiled ?? [] ), ...( this.tests.get( file ) ?? [] ) ];
			const key = JSON.stringify( diagnostics );
			const covered = compiled !== undefined || this.tests.has( file );
			if( this.sent.get( file ) !== key ) this.send( this.workspace.uriFor( file ), diagnostics );
			// a file no check covers any more is cleared once, then forgotten
			if( covered ) this.sent.set( file, key );
			else this.sent.delete( file );
		}
	}
}
