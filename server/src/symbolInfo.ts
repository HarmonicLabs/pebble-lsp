import type { CheckResult, PebbleSymbol, PebbleSymbolKind } from '@harmoniclabs/pebble';

/** the type the check gives `symbol`: its own, else the type map's at its name */
export function typeOfSymbol( symbol: PebbleSymbol, result: CheckResult ): PebbleSymbol['type']
{
	return symbol.type ?? result.sourceTypeMap.typeAt( symbol.source, symbol.nameRange.start )?.type;
}

/** the source text of a declaration, its first line only when it is long (a function's body) */
export function declarationText( symbol: PebbleSymbol ): string
{
	const text = symbol.range.source.text.slice( symbol.range.start, symbol.range.end ).trim();
	const lines = text.split( /\r?\n/ );
	if( lines.length <= 8 ) return text;
	const head = lines[0].replace( /\{\s*$/, '' ).trimEnd();
	return head;
}

/** the comment right above a declaration: `//` lines, or a `/* *\/` block, without the markers */
export function docCommentOf( symbol: PebbleSymbol ): string | undefined
{
	const text = symbol.range.source.text;
	// from the end of the line before the declaration's, upwards
	let end = text.lastIndexOf( '\n', symbol.range.start - 1 );
	const lines: string[] = [];
	while( end > 0 )
	{
		const start = text.lastIndexOf( '\n', end - 1 ) + 1;
		const line = text.slice( start, end ).trim();
		if( line.startsWith( '//' ) )
		{
			lines.unshift( line.replace( /^\/\/\/?\s?/, '' ) );
			end = start - 1;
			continue;
		}
		if( line.endsWith( '*/' ) )
		{
			const close = text.lastIndexOf( '*/', end );
			const open = text.lastIndexOf( '/*', close );
			if( open >= 0 ) lines.unshift(
				text.slice( open + 2, close ).replace( /^\*/, '' )
					.split( /\r?\n/ ).map( l => l.replace( /^\s*\*?\s?/, '' ) ).join( '\n' ).trim()
			);
		}
		break;
	}
	const doc = lines.join( '\n' ).trim();
	return doc.length > 0 ? doc : undefined;
}

const kindWords: Record<PebbleSymbolKind, string> = {
	function: 'function',
	parameter: 'parameter',
	constant: 'const',
	variable: 'let',
	struct: 'struct',
	constructor: 'constructor',
	field: 'field',
	method: 'method',
	type: 'type',
	typeParameter: 'type parameter',
	enum: 'enum',
	enumMember: 'enum member',
	interface: 'interface',
	namespace: 'namespace',
	contract: 'contract',
	contractParam: 'param',
	contractMethod: 'method',
	test: 'test',
	import: 'import',
};

/** one line naming `symbol` and its type: `const LIMIT: int`, `(parameter) r: Coordinates` */
export function signatureOf( symbol: PebbleSymbol, result: CheckResult ): string
{
	const type = typeOfSymbol( symbol, result )?.toString();
	const container = symbol.container ? `${symbol.container.name}.` : '';
	switch( symbol.kind ) {
		case 'function':
		case 'method':
		case 'contractMethod':
		case 'test':
			return declarationText( symbol ).split( /\r?\n/ )[0].replace( /\{.*$/, '' ).trim();
		case 'parameter':
			return `(parameter) ${symbol.name}${type ? ': ' + type : ''}`;
		case 'constant':
		case 'variable':
			return `${kindWords[ symbol.kind ]} ${symbol.name}${type ? ': ' + type : ''}`;
		case 'field':
			return `(field) ${container}${symbol.name}${type ? ': ' + type : fieldTypeText( symbol )}`;
		case 'contractParam':
			return `param ${container}${symbol.name}${type ? ': ' + type : fieldTypeText( symbol )}`;
		case 'constructor':
			return `(constructor) ${container}${symbol.name}`;
		default:
			return `${kindWords[ symbol.kind ]} ${symbol.name}`;
	}
}

/** `: T` from a declaration written `name: T` */
function fieldTypeText( symbol: PebbleSymbol ): string
{
	const decl = declarationText( symbol );
	const colon = decl.indexOf( ':' );
	return colon < 0 ? '' : ': ' + decl.slice( colon + 1 ).replace( /[;,]\s*$/, '' ).trim();
}

export function kindWord( kind: PebbleSymbolKind ): string
{
	return kindWords[ kind ];
}
