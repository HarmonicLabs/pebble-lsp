import { DocumentSymbol, SemanticTokens, SemanticTokensBuilder, SemanticTokensLegend, SymbolInformation, SymbolKind } from 'vscode-languageserver';
import type { CheckResult, PebbleSymbol, PebbleSymbolKind } from '@harmoniclabs/pebble';
import { lineIndexOf, lspRange } from './positions.js';
import { signatureOf } from './symbolInfo.js';
import { uriOf, type Workspace } from './workspace.js';

function symbolKindOf( kind: PebbleSymbolKind ): SymbolKind
{
	switch( kind ) {
		case 'function': case 'test': return SymbolKind.Function;
		case 'method': case 'contractMethod': return SymbolKind.Method;
		case 'parameter': case 'variable': return SymbolKind.Variable;
		case 'constant': return SymbolKind.Constant;
		case 'struct': return SymbolKind.Struct;
		case 'constructor': return SymbolKind.Constructor;
		case 'field': return SymbolKind.Field;
		case 'contractParam': return SymbolKind.Property;
		case 'type': case 'typeParameter': return SymbolKind.TypeParameter;
		case 'enum': return SymbolKind.Enum;
		case 'enumMember': return SymbolKind.EnumMember;
		case 'interface': return SymbolKind.Interface;
		case 'namespace': return SymbolKind.Namespace;
		case 'contract': return SymbolKind.Class;
		case 'import': return SymbolKind.Module;
	}
}

/** declared at a file's top level (not an import, not a local) */
const isTopLevel = ( s: PebbleSymbol ) => s.kind !== 'import' && s.container === undefined && s.visibleIn.start === 0 && s.visibleIn.end === s.nameRange.source.text.length;
/** shown inside its container in an outline (a function's parameters are not) */
const isOutlined = ( s: PebbleSymbol ) => s.kind !== 'parameter';

function outlineOf( symbol: PebbleSymbol, result: CheckResult ): DocumentSymbol
{
	const children = result.symbols.membersOf( symbol ).filter( isOutlined ).map( m => outlineOf( m, result ) );
	const range = lspRange( symbol.range );
	const selection = lspRange( symbol.nameRange );
	return DocumentSymbol.create( symbol.name, signatureOf( symbol, result ), symbolKindOf( symbol.kind ), range, selection, children );
}

export async function documentSymbols( workspace: Workspace, file: string ): Promise<DocumentSymbol[]>
{
	const { result } = await workspace.current( file );
	return result.symbols.declarationsOf( file ).filter( isTopLevel ).map( s => outlineOf( s, result ) );
}

/** the declarations of the projects of the open files whose names contain `query`, ignoring case */
export async function workspaceSymbols( workspace: Workspace, openFiles: string[], query: string ): Promise<SymbolInformation[]>
{
	const q = query.toLowerCase();
	const found = new Map<string, SymbolInformation>();
	const seenFiles = new Set<string>();
	for( const open of openFiles )
	{
		for( const file of workspace.filesOfProject( open ) )
		{
			if( seenFiles.has( file ) ) continue;
			seenFiles.add( file );
			const { result } = await workspace.current( file );
			for( const s of result.symbols.declarationsOf( file ) )
			{
				if( s.kind === 'import' || s.kind === 'parameter' || !( isTopLevel( s ) || s.container ) ) continue;
				if( !s.name.toLowerCase().includes( q ) ) continue;
				const key = `${s.source}:${s.nameRange.start}`;
				if( !found.has( key ) ) found.set( key, SymbolInformation.create( s.name, symbolKindOf( s.kind ), lspRange( s.nameRange ), uriOf( s.source ), s.container?.name ) );
			}
		}
	}
	return [ ...found.values() ];
}

const TOKEN_TYPES = [
	'namespace', 'type', 'struct', 'enum', 'interface', 'typeParameter', 'parameter', 'variable',
	'property', 'enumMember', 'function', 'method',
] as const;
const TOKEN_MODIFIERS = [ 'declaration', 'readonly' ] as const;

export const semanticTokensLegend: SemanticTokensLegend = {
	tokenTypes: [ ...TOKEN_TYPES ],
	tokenModifiers: [ ...TOKEN_MODIFIERS ],
};

function tokenTypeOf( kind: PebbleSymbolKind ): typeof TOKEN_TYPES[number] | undefined
{
	switch( kind ) {
		case 'function': case 'test': return 'function';
		case 'method': case 'contractMethod': return 'method';
		case 'parameter': return 'parameter';
		case 'variable': case 'constant': return 'variable';
		case 'struct': return 'struct';
		case 'constructor': case 'enumMember': return 'enumMember';
		case 'field': case 'contractParam': return 'property';
		case 'type': case 'contract': return 'type';
		case 'typeParameter': return 'typeParameter';
		case 'enum': return 'enum';
		case 'interface': return 'interface';
		case 'namespace': return 'namespace';
		case 'import': return undefined;
	}
}

/** a token for each declared name and each name naming a declaration, by what it names */
export async function semanticTokens( workspace: Workspace, file: string ): Promise<SemanticTokens>
{
	const { result } = await workspace.current( file );
	const { symbols } = result;
	const marks = new Map<number, { start: number, end: number, type: number, modifiers: number }>();
	const add = ( range: { start: number, end: number }, symbol: PebbleSymbol, declaration: boolean ) => {
		const def = symbols.definitionOf( symbol );
		const type = tokenTypeOf( def.kind );
		if( type === undefined || range.end <= range.start || marks.has( range.start ) ) return;
		const modifiers = ( declaration ? 1 : 0 ) | ( def.kind === 'constant' ? 2 : 0 );
		marks.set( range.start, { start: range.start, end: range.end, type: TOKEN_TYPES.indexOf( type ), modifiers });
	};
	for( const s of symbols.declarationsOf( file ) ) add( s.nameRange, s, true );
	for( const r of symbols.referencesIn( file ) ) add( r.range, r.symbol, false );

	const index = lineIndexOf( workspace.textOf( file ) ?? '' );
	const builder = new SemanticTokensBuilder();
	for( const m of [ ...marks.values() ].sort( ( a, b ) => a.start - b.start ) )
	{
		const at = index.positionAt( m.start );
		builder.push( at.line, at.character, m.end - m.start, m.type, m.modifiers );
	}
	return builder.build();
}
