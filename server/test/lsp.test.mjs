// node --test: the server, driven over stdio as VS Code drives it. L1 to L8 are the defects
// that the server built on tree-sitter had.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startServer, fixture, uri, positionOf } from './lspClient.mjs';

const RECT = fixture( 'rects', 'src', 'lib', 'rect.pebble' );
const MAIN = fixture( 'rects', 'src', 'main.pebble' );
const OTHER = fixture( 'rects', 'src', 'other.pebble' );
const ESCROW = fixture( 'escrow', 'src', 'index.pebble' );
const rectText = readFileSync( RECT, 'utf8' );
const mainText = readFileSync( MAIN, 'utf8' );
const escrowText = readFileSync( ESCROW, 'utf8' );

let client;
before( async () => { client = await startServer(); } );
after( async () => { await client.stop(); } );

const at = ( file, text, word, nth ) => ({ textDocument: { uri: uri( file ) }, position: positionOf( text, word, nth ) });
const lines = edits => [ ...new Set( edits.map( e => e.range.start.line + 1 ) ) ].sort( ( a, b ) => a - b );

test( 'L3: diagnostics are pushed only', () => {
	assert.equal( client.init.capabilities.diagnosticProvider, undefined );
});

test( 'L1, L8: an error in an unsaved imported file is shown there, and summed up on the import', async () => {
	client.open( MAIN );
	await client.diagnostics( MAIN, d => d.length === 0 );
	// an error in lib/rect.pebble, not saved
	const broken = rectText.replace( 'return #00;', 'return 1;' );
	client.open( RECT, rectText );
	client.change( RECT, broken );
	try {
		const inRect = await client.diagnostics( RECT, d => d.length > 0 );
		assert.deepEqual( inRect.map( d => d.range.start.line + 1 ), [ positionOf( broken, 'return', 2 ).line + 1 ] );
		const inMain = await client.diagnostics( MAIN, d => d.length > 0 );
		assert.equal( inMain.length, 1 );
		assert.equal( inMain[0].message, `'./lib/rect.pebble' has an error.` );
		assert.equal( inMain[0].relatedInformation[0].location.uri, uri( RECT ) );
	}
	finally {
		// fixed: both clear
		client.change( RECT, rectText );
		await client.diagnostics( RECT, d => d.length === 0 );
		await client.diagnostics( MAIN, d => d.length === 0 );
		client.close( RECT );
	}
});

test( 'L3: one publish per check, not two', async () => {
	client.open( OTHER );
	await client.diagnostics( OTHER, d => d.length === 0 );
	await new Promise( r => setTimeout( r, 400 ) );
	assert.equal( client.published.get( uri( OTHER ) ).length, 1 );
	client.close( OTHER );
});

test( "L2: hover answers from the file's own types", async () => {
	client.open( MAIN );
	const onParam = await client.request( 'textDocument/hover', at( MAIN, mainText, 'c', 3 ) ); // `c.x1`
	assert.match( onParam.contents.value, /\(parameter\) c: Coordinates/ );
	// a comment of main.pebble, where lib/rect.pebble has code at the same offsets
	const onComment = await client.request( 'textDocument/hover', at( MAIN, mainText, 'offsets' ) );
	assert.equal( onComment, null );
});

test( "L4, L6: rename and definition of a parameter are the parameter's", async () => {
	client.open( RECT );
	const edit = await client.request( 'textDocument/rename', { ...at( RECT, rectText, 'r', 0 ), newName: 'rect' } );
	const edits = edit.changes[ uri( RECT ) ];
	// isValidRect's `r` only: its declaration and its four uses
	assert.equal( edits.length, 5 );
	assert.deepEqual( lines( edits ), [ 11, 12 ] );
	assert.equal( Object.keys( edit.changes ).length, 1 );
	const def = await client.request( 'textDocument/definition', at( RECT, rectText, 'r', 6 ) ); // in rectArea's body
	assert.equal( def.range.start.line + 1, 15 );
});

test( 'L5: renaming an imported function from a file importing it renames it everywhere', async () => {
	client.open( MAIN );
	const edit = await client.request( 'textDocument/rename', { ...at( MAIN, mainText, 'rectName', 1 ), newName: 'deedName' } );
	assert.deepEqual( lines( edit.changes[ uri( RECT ) ] ), [ 20 ] );
	assert.deepEqual( lines( edit.changes[ uri( MAIN ) ] ), [ 1, 6 ] );
	assert.deepEqual( lines( edit.changes[ uri( OTHER ) ] ), [ 1, 4 ] );
});

test( 'a rename that would make an error is refused', async () => {
	client.open( MAIN );
	await assert.rejects(
		client.request( 'textDocument/rename', { ...at( MAIN, mainText, 'nameOf', 0 ), newName: 'width' } ),
		/would make an error/
	);
	await assert.rejects(
		client.request( 'textDocument/rename', { ...at( MAIN, mainText, 'nameOf', 0 ), newName: 'const' } ),
		/not a name/
	);
});

test( 'L7: completion after a `.` while the statement does not compile', async () => {
	const typing = mainText.replace( '    const w = c.x1 - c.x0;', '    const w = c.' );
	client.open( MAIN, mainText );
	client.change( MAIN, typing );
	const position = positionOf( typing, 'w', 0 );
	const items = await client.request( 'textDocument/completion', { textDocument: { uri: uri( MAIN ) }, position: { line: position.line, character: typing.split( '\n' )[ position.line ].length } } );
	assert.deepEqual( items.map( i => i.label ).filter( l => /^[xy][01]$/.test( l ) ).sort(), [ 'x0', 'x1', 'y0', 'y1' ] );
	client.change( MAIN, mainText );
});

test( 'references cross files', async () => {
	client.open( RECT );
	const refs = await client.request( 'textDocument/references', { ...at( RECT, rectText, 'Coordinates', 0 ), context: { includeDeclaration: true } } );
	const files = [ ...new Set( refs.map( r => r.uri ) ) ].sort();
	assert.deepEqual( files, [ uri( RECT ), uri( MAIN ), uri( OTHER ) ].sort() );
});

test( 'highlights: the declaration and its uses in the file', async () => {
	client.open( MAIN );
	const marks = await client.request( 'textDocument/documentHighlight', at( MAIN, mainText, 'w', 1 ) );
	assert.equal( marks.length, 2 );
});

test( 'document and workspace symbols', async () => {
	client.open( RECT );
	const symbols = await client.request( 'textDocument/documentSymbol', { textDocument: { uri: uri( RECT ) } } );
	assert.deepEqual( symbols.map( s => s.name ), [ 'Coordinates', 'CANVAS', 'isValidRect', 'rectArea', 'rectName' ] );
	assert.deepEqual( symbols[0].children.map( c => c.name ), [ 'x0', 'y0', 'x1', 'y1' ] );
	const found = await client.request( 'workspace/symbol', { query: 'rect' } );
	assert.ok( [ 'isValidRect', 'rectArea', 'rectName' ].every( n => found.some( s => s.name === n ) ) );
});

test( 'signature help in a call', async () => {
	const typing = mainText.replace( 'const nm = rectName( c );', 'const nm = rectName( ' );
	client.open( MAIN, mainText );
	client.change( MAIN, typing );
	const line = positionOf( typing, 'nm', 0 ).line;
	const help = await client.request( 'textDocument/signatureHelp', { textDocument: { uri: uri( MAIN ) }, position: { line, character: typing.split( '\n' )[ line ].length } } );
	assert.equal( help.signatures[0].label, 'rectName( r: Coordinates ): bytes' );
	assert.equal( help.activeParameter, 0 );
	assert.equal( help.signatures[0].documentation, "the name of a rectangle's deed" );
	client.change( MAIN, mainText );
});

test( 'semantic tokens name what each name is', async () => {
	client.open( MAIN );
	const { data } = await client.request( 'textDocument/semanticTokens/full', { textDocument: { uri: uri( MAIN ) } } );
	const legend = client.init.capabilities.semanticTokensProvider.legend.tokenTypes;
	// decode the first token: `Coordinates` in the import
	const first = { line: data[0], character: data[1], length: data[2], type: legend[ data[3] ] };
	assert.deepEqual( first, { line: 0, character: positionOf( mainText, 'Coordinates' ).character, length: 'Coordinates'.length, type: 'struct' } );
});

test( 'a name used without its import gets the import as a quick fix', async () => {
	const using = mainText + '\nexport function area( c: Coordinates ): int { return rectArea( c ); }\n';
	client.open( MAIN, mainText );
	client.change( MAIN, using );
	const diagnostics = await client.diagnostics( MAIN, d => d.some( x => x.code === 256 ) );
	const actions = await client.request( 'textDocument/codeAction', { textDocument: { uri: uri( MAIN ) }, range: diagnostics[0].range, context: { diagnostics } } );
	assert.equal( actions[0].title, `Import 'rectArea' from "./lib/rect.pebble"` );
	const [ edit ] = actions[0].edit.changes[ uri( MAIN ) ];
	assert.equal( edit.newText, ', rectArea' );
	assert.equal( edit.range.start.line, 0 );
	client.change( MAIN, mainText );
});

test( 'contracts: `this.param`, the context, a state field', async () => {
	client.open( ESCROW );
	const onParam = await client.request( 'textDocument/hover', at( ESCROW, escrowText, 'owner', 1 ) );
	assert.match( onParam.contents.value, /param Escrow\.owner: PubKeyHash/ );
	const def = await client.request( 'textDocument/definition', at( ESCROW, escrowText, 'deadline', 2 ) );
	assert.equal( def.range.start.line + 1, 9 );
	const inside = escrowText.replace( 'const { tx, state: { deadline } } = context;', 'const {  } = context;' );
	client.change( ESCROW, inside );
	const line = positionOf( inside, 'const', 0 ).line;
	const items = await client.request( 'textDocument/completion', { textDocument: { uri: uri( ESCROW ) }, position: { line, character: inside.split( '\n' )[ line ].indexOf( '{' ) + 2 } } );
	assert.ok( [ 'tx', 'state', 'spendingRef' ].every( n => items.some( i => i.label === n ) ), JSON.stringify( items.map( i => i.label ) ) );
	client.change( ESCROW, escrowText );
});

// VS Code on Windows spells file URIs its own way (`file:///c%3A/...`): the open document was
// looked up by the URI the server made from its path, missed, and its unsaved text ignored
test( 'an open document is found however the client spells its URI', async () => {
	const spelled = uri( OTHER ).replace( /\/([a-z])([a-z]*)\//, ( _, c, rest ) => `/%${c.charCodeAt( 0 ).toString( 16 )}${rest}/` );
	assert.notEqual( spelled, uri( OTHER ) );
	const broken = readFileSync( OTHER, 'utf8' ).replace( 'return rectName( c );', 'return 1;' );
	client.open( OTHER, broken, spelled );
	try {
		const deadline = Date.now() + 5000;
		while( !( client.publishedAt( spelled )?.length > 0 ) && Date.now() < deadline ) await new Promise( r => setTimeout( r, 100 ) );
		assert.equal( client.publishedAt( spelled )?.[0]?.message, "Type 'int' is not assignable to type 'bytes'." );
	}
	finally { client.close( OTHER, spelled ); }
});

test( 'a statement that does not parse leaves the rest of the file checked, and typed', async () => {
	// an unclosed call in `nameOf`, and `width`, after it, returning bytes
	const broken = mainText.replace( 'const nm = rectName( c );', 'const nm = rectName( c;' ).replace( '    return w;', '    return #00;' );
	client.open( MAIN, mainText );
	client.change( MAIN, broken );
	try {
		const diagnostics = await client.diagnostics( MAIN, d => d.length > 1 );
		assert.ok( diagnostics.some( d => d.message === "')' expected." ), JSON.stringify( diagnostics.map( d => d.message ) ) );
		const wrongType = diagnostics.find( d => d.message === "Type 'bytes' is not assignable to type 'int'." );
		assert.equal( wrongType?.range.start.line, positionOf( broken, 'return', 1 ).line );
		const onParam = await client.request( 'textDocument/hover', at( MAIN, broken, 'c', 4 ) ); // `c.x1`, in `width`
		assert.match( onParam.contents.value, /\(parameter\) c: Coordinates/ );
	}
	finally {
		client.change( MAIN, mainText );
		await client.diagnostics( MAIN, d => d.length === 0 );
	}
});

test( 'what Pebble 0.6 added checks clean: a map literal, `case` on an optional, `+=`', async () => {
	// a file of the project that is not on disk yet
	const NEW = fixture( 'rects', 'src', 'new.pebble' );
	client.open( NEW, [
		'export function bump( n: int ): int {',
		'    let total = n;',
		'    total += 1;',
		'    return total;',
		'}',
		'export function lookup( k: bytes ): int {',
		'    const m: LinearMap<bytes, int> = { #01: 10, #02: 20 };',
		'    return case m.find( ( e ) => e.key == k ) is Some{ value } => value.value is None{} => 0;',
		'}',
		'',
	].join( '\n' ) );
	try { assert.deepEqual( await client.diagnostics( NEW ), [] ); }
	finally { client.close( NEW ); }
});

test( 'Pebble 0.6.2 to 0.6.4 syntax checks clean: int match, fail arm, top-level using, callable struct field', async () => {
	const NEW = fixture( 'rects', 'src', 'v064.pebble' );
	client.open( NEW, [
		'namespace Math {',
		'    export function double( x: int ): int { return x * 2; }',
		'}',
		'using { double } = Math;',
		'runtime struct Ops { apply: ( x: int ) => int }',
		'export function dispatch( n: int ): int {',
		'    const ops = Ops{ apply: double };',
		'    if( n < 0 ) fail;',
		'    return case n is 0 => 0 is 1 => ops.apply( 1 ) else fail;',
		'}',
		'',
	].join( '\n' ) );
	try { assert.deepEqual( await client.diagnostics( NEW ), [] ); }
	finally { client.close( NEW ); }
});

test( 'profiling a test returns CPU, memory, script size and a formatted report', async () => {
	const DBG = fixture( 'debug', 'src', 'index.test.pebble' );
	client.open( DBG );
	try {
		const res = await client.request( 'workspace/executeCommand', {
			command: 'pebble.server.profileTest',
			arguments: [ uri( DBG ), 'passes' ],
		});
		assert.equal( res.error, undefined );
		assert.equal( res.passed, true );
		assert.ok( res.cpu > 0 );
		assert.ok( res.mem > 0 );
		assert.ok( res.scriptBytes > 0 );
		assert.match( res.text, /test passes/ );
		assert.match( res.text, /Script Size Breakdown/ );
	}
	finally { client.close( DBG ); }
});
