import { Hover, MarkupKind } from 'vscode-languageserver';
import { tokenize } from '@harmoniclabs/pebble';
import { lineIndexOf, lspRange } from './positions.js';
import { declarationText, docCommentOf, signatureOf } from './symbolInfo.js';
import type { Workspace } from './workspace.js';

/** what the Pebble keywords do, for hovering one */
const KEYWORDS: Record<string, string> = {
	const: 'Declares a constant. Its value is computed where it is first read.',
	let: 'Declares a variable that can be assigned again.',
	function: 'Declares a function.',
	return: 'Returns a value from a function.',
	if: 'Runs a statement when a condition is true.',
	else: 'The statement an `if` runs when its condition is false.',
	for: 'A loop: `for( init; condition; update )` or `for( const x of xs )`.',
	while: 'Repeats a statement while a condition is true.',
	break: 'Leaves the innermost loop.',
	continue: 'Goes on with the next iteration of the innermost loop.',
	match: 'Runs the branch whose `when` pattern the value matches.',
	when: 'A branch of a `match`.',
	case: 'An expression choosing a value by the pattern a value matches (`case x is ...`).',
	is: 'Tests a value against a constructor pattern.',
	assert: 'Fails the script unless the condition is true; `else` gives the message.',
	fail: 'Fails the script, with an optional message.',
	trace: 'Logs a value when the script runs.',
	struct: 'Declares a struct: one or more constructors with fields.',
	data: '`data struct`: a struct encoded as data.',
	type: 'Declares a type alias, or methods for a type (`type T implements { ... }`).',
	implements: 'Declares the methods of a type, or of an interface.',
	interface: 'Declares an interface: methods a type can implement.',
	enum: 'Declares an enumeration.',
	namespace: 'Groups declarations under a name.',
	import: 'Imports declarations from another file.',
	export: 'Makes a declaration importable from other files.',
	from: 'The file an `import` or `export` reads.',
	as: 'Converts a value to a type, or names an import.',
	contract: 'Declares a contract: its parameters, states and methods.',
	param: 'A contract parameter, applied when the script is built; read as `this.name`.',
	state: 'A contract state: the datum of the UTxOs its `spend` methods unlock.',
	spend: 'A contract method run when a UTxO at the contract is spent.',
	mint: 'A contract method run when tokens of the contract\'s policy are minted or burnt.',
	withdraw: 'A contract method run on a withdrawal from the contract\'s stake credential.',
	certify: 'A contract method run on a certificate for the contract\'s credential.',
	propose: 'A contract method run on a governance proposal.',
	vote: 'A contract method run on a vote by the contract.',
	guard: 'A contract method guarding a (sub-)transaction (Plutus V4).',
	context: 'The script context of a contract method; destructure the fields the method has.',
	this: 'In a contract method, `this.name` reads the contract parameter `name`.',
	test: 'Declares a test: `pebble test` runs it.',
	true: 'The boolean true.',
	false: 'The boolean false.',
};

export async function hover( workspace: Workspace, file: string, offset: number ): Promise<Hover | null>
{
	const check = await workspace.current( file );
	const { symbols, sourceTypeMap } = check.result;

	const named = symbols.symbolAt( file, offset );
	if( named )
	{
		const symbol = symbols.definitionOf( named );
		const doc = docCommentOf( symbol );
		const code = symbol.kind === 'struct' || symbol.kind === 'type' || symbol.kind === 'enum'
			? declarationText( symbol )
			: signatureOf( symbol, check.result );
		const at = symbols.references( named ).find( r => r.range.source.absoluteProjPath === file && r.range.start <= offset && offset < r.range.end )?.range
			?? ( named.source === file ? named.nameRange : undefined );
		return {
			contents: { kind: MarkupKind.Markdown, value: [ '```pebble', code, '```', ...( doc ? [ '', doc ] : [] ) ].join( '\n' ) },
			range: at ? lspRange( at ) : undefined,
		};
	}

	const typed = sourceTypeMap.typeAt( file, offset );
	if( typed && typed.kind !== 'type-reference' )
	{
		const text = workspace.textOf( file ) ?? '';
		return {
			contents: { kind: MarkupKind.Markdown, value: [ '```pebble', `${typed.name ?? text.slice( typed.start, typed.end ).split( '\n' )[0]}: ${typed.type.toString()}`, '```' ].join( '\n' ) },
			range: lineIndexOf( text ).range( typed.start, typed.end ),
		};
	}

	const text = workspace.textOf( file );
	if( text === undefined ) return null;
	const token = tokenize( text ).find( t => t.start <= offset && offset < t.end );
	const word = token && text.slice( token.start, token.end );
	if( word && KEYWORDS[ word ] ) return {
		contents: { kind: MarkupKind.Markdown, value: `\`${word}\`: ${KEYWORDS[ word ]}` },
		range: lineIndexOf( text ).range( token!.start, token!.end ),
	};
	return null;
}
