import { DocumentHighlight, DocumentHighlightKind, Location, Range, ResponseError, TextEdit, WorkspaceEdit } from 'vscode-languageserver';
import { tokenize } from '@harmoniclabs/pebble';
import type { PebbleSymbol, SymbolIndex } from '@harmoniclabs/pebble';
import { lineIndexOf, lspRange, type SourceRangeLike } from './positions.js';
import { uriOf, type FileCheck, type Workspace } from './workspace.js';

/** the declaration `symbol` names through imports of the same name (an alias is its own name) */
export function nameRootOf( symbol: PebbleSymbol ): PebbleSymbol
{
	const seen = new Set<PebbleSymbol>();
	while( symbol.target && symbol.target.name === symbol.name && !seen.has( symbol ) )
	{
		seen.add( symbol );
		symbol = symbol.target;
	}
	return symbol;
}

/** the symbol `index` has for a declaration of another check */
function same( index: SymbolIndex, symbol: PebbleSymbol ): PebbleSymbol | undefined
{
	const local = index.symbolAt( symbol.source, symbol.nameRange.start );
	return local && local.source === symbol.source && local.nameRange.start === symbol.nameRange.start ? local : undefined;
}

export async function definition( workspace: Workspace, file: string, offset: number ): Promise<Location | null>
{
	const { result } = await workspace.current( file );
	const named = result.symbols.symbolAt( file, offset );
	if( !named ) return null;
	const symbol = result.symbols.definitionOf( named );
	return Location.create( uriOf( symbol.source ), lspRange( symbol.nameRange ) );
}

interface Ref { file: string; range: SourceRangeLike; write: boolean; }

/**
 * Every place naming what `file` names at `offset`, in its project: each project file is
 * checked as an entry, so the files importing the declaration are read too. `undefined` when
 * nothing is named there.
 */
export async function referencesAt( workspace: Workspace, file: string, offset: number ): Promise<{ root: PebbleSymbol, refs: Ref[] } | undefined>
{
	const own = await workspace.current( file );
	const named = own.result.symbols.symbolAt( file, offset );
	if( !named ) return undefined;
	const root = nameRootOf( named );
	const refs = new Map<string, Ref>();
	const checks: FileCheck[] = [ own, ...( await workspace.checksOfProject( file ) ) ];
	for( const check of checks )
	{
		const local = same( check.result.symbols, root );
		if( !local ) continue;
		for( const r of check.result.symbols.references( local ) )
		{
			const f = r.range.source.absoluteProjPath;
			refs.set( `${f}:${r.range.start}:${r.range.end}`, { file: f, range: r.range, write: r.write } );
		}
	}
	return { root, refs: [ ...refs.values() ].sort( ( a, b ) => a.file < b.file ? -1 : a.file > b.file ? 1 : a.range.start - b.range.start ) };
}

export async function references( workspace: Workspace, file: string, offset: number, includeDeclaration: boolean ): Promise<Location[]>
{
	const found = await referencesAt( workspace, file, offset );
	if( !found ) return [];
	const locations = found.refs.map( r => Location.create( uriOf( r.file ), lspRange( r.range ) ) );
	if( includeDeclaration ) locations.unshift( Location.create( uriOf( found.root.source ), lspRange( found.root.nameRange ) ) );
	return locations;
}

export async function highlights( workspace: Workspace, file: string, offset: number ): Promise<DocumentHighlight[]>
{
	const { result } = await workspace.current( file );
	const named = result.symbols.symbolAt( file, offset );
	if( !named ) return [];
	const root = nameRootOf( named );
	const marks: DocumentHighlight[] = [];
	if( root.source === file ) marks.push( DocumentHighlight.create( lspRange( root.nameRange ), DocumentHighlightKind.Write ) );
	for( const r of result.symbols.references( root ) )
	{
		if( r.range.source.absoluteProjPath !== file ) continue;
		marks.push( DocumentHighlight.create( lspRange( r.range ), r.write ? DocumentHighlightKind.Write : DocumentHighlightKind.Read ) );
	}
	return marks;
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED = new Set([
	'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'of', 'while', 'break', 'continue',
	'match', 'when', 'case', 'is', 'assert', 'fail', 'trace', 'struct', 'data', 'runtime', 'untagged',
	'type', 'implements', 'interface', 'enum', 'namespace', 'import', 'export', 'from', 'as', 'contract',
	'param', 'state', 'spend', 'mint', 'certify', 'withdraw', 'propose', 'vote', 'guard', 'top', 'nested',
	'context', 'this', 'test', 'via', 'true', 'false', 'undefined', 'void', 'int', 'bytes', 'string',
	'boolean', 'data', 'using', 'redeemerof',
]);

/** the range rename can change at `offset`, and the name there; `undefined` where it cannot */
export async function prepareRename( workspace: Workspace, file: string, offset: number ): Promise<{ range: Range, placeholder: string } | undefined>
{
	const { result } = await workspace.current( file );
	const named = result.symbols.symbolAt( file, offset );
	if( !named ) return undefined;
	const root = nameRootOf( named );
	// a declaration in a file of the project, not of a library
	if( !workspace.filesOfProject( file ).includes( root.source ) ) return undefined;
	const text = workspace.textOf( file ) ?? '';
	const token = tokenize( text ).find( t => t.start <= offset && offset <= t.end && IDENTIFIER.test( text.slice( t.start, t.end ) ) );
	if( !token ) return undefined;
	return { range: lineIndexOf( text ).range( token.start, token.end ), placeholder: text.slice( token.start, token.end ) };
}

/**
 * Renames what `file` names at `offset`: its declaration and every reference in the project.
 * The renamed files are checked in memory first; a rename that adds an error is refused with it.
 * In a shorthand destructuring (`{ x0 }`) the label names the field and declares a variable: the
 * one renamed gets its own name there (`x0: renamed`, `renamed: x0`).
 */
export async function rename( workspace: Workspace, file: string, offset: number, newName: string ): Promise<WorkspaceEdit>
{
	if( !IDENTIFIER.test( newName ) || RESERVED.has( newName ) )
		throw new ResponseError( 0, `'${newName}' is not a name a declaration can have` );
	const prepared = await prepareRename( workspace, file, offset );
	const found = prepared && await referencesAt( workspace, file, offset );
	if( !found ) throw new ResponseError( 0, 'Nothing to rename here' );
	const { root, refs } = found;
	const oldName = root.name;

	const edits = new Map<string, { start: number, end: number, text: string }[]>();
	const add = ( f: string, start: number, end: number, text: string ) => {
		const list = edits.get( f ) ?? [];
		if( !list.some( e => e.start === start ) ) list.push({ start, end, text });
		edits.set( f, list );
	};
	const checkOf = async ( f: string ) => ( await workspace.current( f ) ).result.symbols;

	// the declaration: a variable declared by a shorthand label keeps the label
	const rootIndex = await checkOf( root.source );
	const labelOfRoot = rootIndex.symbolAt( root.source, root.nameRange.start );
	if( labelOfRoot && labelOfRoot !== same( rootIndex, root ) && labelOfRoot.kind === 'field' )
		add( root.source, root.nameRange.start, root.nameRange.end, `${oldName}: ${newName}` );
	else add( root.source, root.nameRange.start, root.nameRange.end, newName );

	for( const r of refs )
	{
		const index = await checkOf( r.file );
		// a field named by a shorthand label, which also declares a variable of its name
		const declared = root.kind === 'field' ? index.declarationsOf( r.file ).find( s => s.nameRange.start === r.range.start && s.kind !== 'field' ) : undefined;
		add( r.file, r.range.start, r.range.end, declared ? `${newName}: ${oldName}` : newName );
	}

	// checked in memory: no error the files did not have
	const overlay = new Map<string, string>();
	for( const [ f, list ] of edits )
	{
		let text = workspace.textOf( f ) ?? '';
		for( const e of [ ...list ].sort( ( a, b ) => b.start - a.start ) ) text = text.slice( 0, e.start ) + e.text + text.slice( e.end );
		overlay.set( f, text );
	}
	const errors = ( diagnostics: { category: number, code: number, message: string }[] ) =>
		diagnostics.filter( d => d.category === 3 ).map( d => `${d.code} ${d.message}` );
	for( const entry of new Set<string>([ file, ...edits.keys() ]) )
	{
		const before = new Set( errors( ( await workspace.current( entry ) ).result.diagnostics ) );
		const added = errors( ( await workspace.checkWith( entry, overlay ) ).diagnostics ).find( e => !before.has( e ) );
		if( added ) throw new ResponseError( 0, `Renaming '${oldName}' to '${newName}' would make an error: ${added.replace( /^\d+ /, '' )}` );
	}

	const changes: Record<string, TextEdit[]> = {};
	for( const [ f, list ] of edits )
	{
		const index = lineIndexOf( workspace.textOf( f ) ?? '' );
		changes[ uriOf( f ) ] = list.map( e => TextEdit.replace( index.range( e.start, e.end ), e.text ) );
	}
	return { changes };
}
