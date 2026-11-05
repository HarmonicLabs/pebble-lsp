import { CompletionItem, CompletionItemKind, MarkupKind, ParameterInformation, SignatureHelp, SignatureInformation } from 'vscode-languageserver';
import { tokenize, Token } from '@harmoniclabs/pebble';
import type { CheckResult, PebbleSymbol, PebbleSymbolKind, TokenInfo } from '@harmoniclabs/pebble';
import { resolveImport } from './diagnostics.js';
import { docCommentOf, signatureOf, typeOfSymbol } from './symbolInfo.js';
import type { Workspace } from './workspace.js';

/** a compiler type (`TirType`, which the package does not export by name) */
type TirType = NonNullable<PebbleSymbol['type']>;

/** what a call of a value of `type` returns, or one of its elements, if it has them */
function returnTypeOf( type: TirType ): TirType | undefined
{
	return 'returnType' in type ? type.returnType : undefined;
}
function elementTypeOf( type: TirType ): TirType | undefined
{
	return 'typeArg' in type ? type.typeArg : undefined;
}

const KEYWORDS = [
	'const', 'let', 'function', 'return', 'if', 'else', 'for', 'of', 'while', 'break', 'continue',
	'match', 'when', 'case', 'is', 'assert', 'fail', 'trace', 'struct', 'data', 'type', 'implements',
	'interface', 'enum', 'namespace', 'import', 'export', 'from', 'as', 'contract', 'param', 'state',
	'spend', 'mint', 'certify', 'withdraw', 'propose', 'vote', 'guard', 'context', 'this', 'test',
	'true', 'false',
];
/** types every file has */
const BUILTIN_TYPES = [ 'int', 'bytes', 'string', 'boolean', 'data', 'void', 'List', 'LinearMap', 'Optional' ];

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function completionKindOf( kind: PebbleSymbolKind ): CompletionItemKind
{
	switch( kind ) {
		case 'function': case 'test': return CompletionItemKind.Function;
		case 'method': case 'contractMethod': return CompletionItemKind.Method;
		case 'parameter': case 'variable': return CompletionItemKind.Variable;
		case 'constant': return CompletionItemKind.Constant;
		case 'struct': return CompletionItemKind.Struct;
		case 'constructor': return CompletionItemKind.Constructor;
		case 'field': case 'contractParam': return CompletionItemKind.Field;
		case 'type': case 'typeParameter': return CompletionItemKind.TypeParameter;
		case 'enum': return CompletionItemKind.Enum;
		case 'enumMember': return CompletionItemKind.EnumMember;
		case 'interface': return CompletionItemKind.Interface;
		case 'namespace': return CompletionItemKind.Module;
		case 'contract': return CompletionItemKind.Class;
		case 'import': return CompletionItemKind.Reference;
	}
}

function itemOf( symbol: PebbleSymbol, result: CheckResult, definitionOf: ( s: PebbleSymbol ) => PebbleSymbol ): CompletionItem
{
	const def = definitionOf( symbol );
	const doc = docCommentOf( def );
	return {
		label: symbol.name,
		kind: completionKindOf( def.kind ),
		detail: signatureOf( def, result ),
		documentation: doc ? { kind: MarkupKind.Markdown, value: doc } : undefined,
	};
}

/** the index of the last token starting before `offset` */
function lastBefore( tokens: TokenInfo[], offset: number ): number
{
	let k = -1;
	for( let i = 0; i < tokens.length && tokens[i].start < offset; i++ ) k = i;
	return k;
}

/** going left from token `k`, the unmatched opening token (`(`, `[` or `{`), and its index */
function openerBefore( tokens: TokenInfo[], k: number ): number
{
	let depth = 0;
	for( let i = k; i >= 0; i-- )
	{
		const kind = tokens[i].kind;
		if( kind === Token.CloseParen || kind === Token.CloseBracket || kind === Token.CloseBrace ) depth++;
		else if( kind === Token.OpenParen || kind === Token.OpenBracket || kind === Token.OpenBrace )
		{
			if( depth === 0 ) return i;
			depth--;
		}
	}
	return -1;
}

/** going right from the opener at `open`, the index of its closing token */
function closerAfter( tokens: TokenInfo[], open: number ): number
{
	let depth = 0;
	for( let i = open; i < tokens.length; i++ )
	{
		const kind = tokens[i].kind;
		if( kind === Token.OpenParen || kind === Token.OpenBracket || kind === Token.OpenBrace ) depth++;
		else if( kind === Token.CloseParen || kind === Token.CloseBracket || kind === Token.CloseBrace )
		{
			depth--;
			if( depth === 0 ) return i;
		}
	}
	return -1;
}

/**
 * The type of the expression that ends at token `k` (the receiver of a `.` after it): the check's,
 * when the expression compiled; else the names of `a.b().c` resolved in turn, from the
 * declarations visible there (the statement being written often does not compile).
 */
function typeEndingAt( text: string, tokens: TokenInfo[], k: number, file: string, offset: number, result: CheckResult ): TirType | undefined
{
	if( k < 0 ) return undefined;
	const end = tokens[k].end;
	let best: { start: number, end: number, type: TirType } | undefined = undefined;
	for( const e of result.sourceTypeMap.entriesOf( file ) )
		if( e.end === end && e.kind !== 'type-reference' && ( !best || e.start > best.start ) ) best = e;
	if( best ) return best.type;

	// the chain: names, calls `( ... )` and accesses `[ ... ]`, left to right
	const chain: ( { name: string } | { call: true } | { index: true } )[] = [];
	let i = k;
	while( i >= 0 )
	{
		const t = tokens[i];
		const word = text.slice( t.start, t.end );
		if( t.kind === Token.CloseParen || t.kind === Token.CloseBracket )
		{
			const open = openerBefore( tokens, i - 1 );
			if( open < 0 ) return undefined;
			chain.unshift( t.kind === Token.CloseParen ? { call: true } : { index: true } );
			i = open - 1;
			continue;
		}
		if( !IDENTIFIER.test( word ) ) return undefined;
		chain.unshift({ name: word });
		if( i > 0 && tokens[ i - 1 ].kind === Token.Dot ) { i -= 2; continue; }
		break;
	}
	const first = chain.shift();
	if( !first || !( 'name' in first ) ) return undefined;
	const base = result.symbols.visibleAt( file, offset ).find( s => s.name === first.name );
	let type: TirType | undefined = base && typeOfSymbol( result.symbols.definitionOf( base ), result );
	for( const step of chain )
	{
		if( !type ) return undefined;
		if( 'name' in step ) type = result.sourceTypeMap.membersOfType( type ).find( m => m.name === step.name )?.type;
		else if( 'call' in step ) type = returnTypeOf( type );
		else type = elementTypeOf( type );
	}
	return type;
}

export async function completion( workspace: Workspace, file: string, offset: number ): Promise<CompletionItem[]>
{
	const text = workspace.textOf( file ) ?? '';
	const tokens = tokenize( text );
	const { result } = await workspace.current( file );
	const { symbols } = result;
	const definitionOf = ( s: PebbleSymbol ) => symbols.definitionOf( s );

	// the word being written, and the token before it
	let k = lastBefore( tokens, offset );
	if( k >= 0 && tokens[k].end >= offset && IDENTIFIER.test( text.slice( tokens[k].start, tokens[k].end ) ) ) k--;
	const prev = k >= 0 ? tokens[k] : undefined;

	if( prev?.kind === Token.Dot )
	{
		const receiver = tokens[ k - 1 ];
		// `this.`: the contract's params
		if( receiver?.kind === Token.This )
		{
			const contract = symbols.declarationsOf( file ).find( s => s.kind === 'contract' && s.range.start <= offset && offset < s.range.end );
			return contract
				? symbols.membersOf( contract ).filter( m => m.kind === 'contractParam' ).map( m => itemOf( m, result, definitionOf ) )
				: [];
		}
		const type = typeEndingAt( text, tokens, k - 1, file, offset, result );
		if( !type ) return [];
		return result.sourceTypeMap.membersOfType( type ).map( m => ({
			label: m.name,
			kind: m.kind === 'field' ? CompletionItemKind.Field : CompletionItemKind.Method,
			detail: m.type.toString(),
		}) );
	}

	const open = openerBefore( tokens, k );
	if( open >= 0 && tokens[ open ].kind === Token.OpenBrace )
	{
		const close = closerAfter( tokens, open );
		// `const { ... } = context`: the fields of this method's context
		if( close >= 0 && tokens[ close + 1 ]?.kind === Token.Equals && tokens[ close + 2 ]?.kind === Token.Context )
		{
			const fields = symbols.contextFieldsAt( file, offset ) ?? [];
			return fields.map( name => ({ label: name, kind: CompletionItemKind.Field, detail: 'context' }) );
		}
		// `import { ... } from "./x"`: what x exports
		if( tokens[ open - 1 ]?.kind === Token.Import && close >= 0 && tokens[ close + 1 ]?.kind === Token.From && tokens[ close + 2 ]?.kind === Token.StringLiteral )
		{
			const literal = tokens[ close + 2 ];
			const target = resolveImport( file, text.slice( literal.start + 1, literal.end - 1 ) );
			const imported = await workspace.current( target );
			return imported.result.symbols.declarationsOf( target )
				.filter( s => s.exported && s.visibleIn.start === 0 )
				.map( s => itemOf( s, imported.result, d => imported.result.symbols.definitionOf( d ) ) );
		}
	}

	const visible = symbols.visibleAt( file, offset );
	// a type annotation: types only
	if( prev?.kind === Token.Colon && tokens[ k - 1 ] && ( IDENTIFIER.test( text.slice( tokens[ k - 1 ].start, tokens[ k - 1 ].end ) ) || tokens[ k - 1 ].kind === Token.CloseParen ) )
	{
		const typeKinds = new Set<PebbleSymbolKind>([ 'struct', 'type', 'enum', 'interface', 'typeParameter' ]);
		return [
			...visible.filter( s => typeKinds.has( definitionOf( s ).kind ) ).map( s => itemOf( s, result, definitionOf ) ),
			...BUILTIN_TYPES.map( name => ({ label: name, kind: CompletionItemKind.TypeParameter, detail: 'built-in type' }) ),
		];
	}

	return [
		...visible.filter( s => s.kind !== 'test' ).map( s => itemOf( s, result, definitionOf ) ),
		...KEYWORDS.map( label => ({ label, kind: CompletionItemKind.Keyword }) ),
		...BUILTIN_TYPES.map( label => ({ label, kind: CompletionItemKind.TypeParameter, detail: 'built-in type' }) ),
	];
}

/** the call around `offset`: its function's parameters, and the one being written */
export async function signatureHelp( workspace: Workspace, file: string, offset: number ): Promise<SignatureHelp | null>
{
	const text = workspace.textOf( file ) ?? '';
	const tokens = tokenize( text );
	const k = lastBefore( tokens, offset );
	let open = openerBefore( tokens, k );
	// the innermost call, not a `[` or `{` inside its arguments
	while( open >= 0 && tokens[ open ].kind !== Token.OpenParen ) open = openerBefore( tokens, open - 1 );
	if( open < 1 ) return null;
	const callee = tokens[ open - 1 ];
	const name = text.slice( callee.start, callee.end );
	if( !IDENTIFIER.test( name ) ) return null;

	let active = 0, depth = 0;
	for( let i = open + 1; i <= k; i++ )
	{
		const kind = tokens[i].kind;
		if( kind === Token.OpenParen || kind === Token.OpenBracket || kind === Token.OpenBrace ) depth++;
		else if( kind === Token.CloseParen || kind === Token.CloseBracket || kind === Token.CloseBrace ) depth--;
		else if( kind === Token.Comma && depth === 0 ) active++;
	}

	const { result } = await workspace.current( file );
	const { symbols } = result;
	const named = symbols.symbolAt( file, callee.start )
		?? ( tokens[ open - 2 ]?.kind !== Token.Dot ? symbols.visibleAt( file, offset ).find( s => s.name === name ) : undefined );
	const fn = named && symbols.definitionOf( named );
	if( !fn || !( fn.kind === 'function' || fn.kind === 'method' || fn.kind === 'contractMethod' ) ) return null;

	const params = symbols.membersOf( fn )
		.filter( m => m.kind === 'parameter' && !( fn.kind === 'method' && ( m.name === 'self' || m.name === 'this' ) ) )
		.sort( ( a, b ) => a.nameRange.start - b.nameRange.start );
	const parts = params.map( p => {
		const type = typeOfSymbol( p, result );
		return type ? `${p.name}: ${type.toString()}` : p.name;
	});
	const fnType = typeOfSymbol( fn, result );
	const returnType = fnType && returnTypeOf( fnType )?.toString();
	let label = `${fn.name}( `;
	const parameters: ParameterInformation[] = [];
	parts.forEach( ( part, i ) => {
		if( i > 0 ) label += ', ';
		parameters.push( ParameterInformation.create( [ label.length, label.length + part.length ] ) );
		label += part;
	});
	label += parts.length > 0 ? ' )' : ')';
	if( returnType ) label += `: ${returnType}`;
	const doc = docCommentOf( fn );
	return {
		signatures: [ SignatureInformation.create( label, doc, ...parameters ) ],
		activeSignature: 0,
		activeParameter: Math.min( active, Math.max( 0, parameters.length - 1 ) ),
	};
}
