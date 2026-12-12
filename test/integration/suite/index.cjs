// Runs in VS Code. The milestone's check: a test that fails, `Pebble: Run Tests`, and the failure
// underlined where it failed (in the function the test calls). Hover and go to definition too,
// through VS Code's own commands.
const vscode = require( 'vscode' );
const assert = require( 'node:assert/strict' );
const path = require( 'node:path' );

/** `get()` until `ok` holds for its value (the server answers once it has checked the file) */
async function eventually( get, ok, ms = 30000 ) {
	const until = Date.now() + ms;
	for( ;; ) {
		const value = await get();
		if( ok( value ) || Date.now() > until ) return value;
		await new Promise( resolve => setTimeout( resolve, 250 ) );
	}
}

exports.run = async function () {
	const uri = vscode.Uri.file( path.join( vscode.workspace.workspaceFolders[0].uri.fsPath, 'src', 'index.pebble' ) );
	const document = await vscode.workspace.openTextDocument( uri );
	await vscode.window.showTextDocument( document );
	await vscode.extensions.getExtension( 'HarmonicLabs.pebble-lsp' ).activate();

	// `check` in `const b = check( a );`, line 7
	const call = new vscode.Position( 6, document.lineAt( 6 ).text.indexOf( 'check' ) + 1 );
	const hovers = await eventually( () => vscode.commands.executeCommand( 'vscode.executeHoverProvider', uri, call ), h => h.length > 0 );
	const text = hovers.flatMap( h => h.contents ).map( c => typeof c === 'string' ? c : c.value ).join( '\n' );
	assert.match( text, /function check\( a: int \): int/ );
	const [ definition ] = await vscode.commands.executeCommand( 'vscode.executeDefinitionProvider', uri, call );
	assert.equal( ( definition.targetRange ?? definition.range ).start.line, 0 );

	// the test `small` fails at `assert a > 10`, line 2
	await vscode.commands.executeCommand( 'pebble.runTests' );
	const failures = await eventually(
		() => vscode.languages.getDiagnostics( uri ).filter( d => d.source === 'pebble test' ),
		d => d.length > 0
	);
	assert.equal( failures.length, 1 );
	assert.equal( failures[0].range.start.line, 1 );
	assert.match( failures[0].message, /small|too small/ );

	// both Debug test and Profile test lenses sit above `test fine()`
	const lenses = await vscode.commands.executeCommand( 'vscode.executeCodeLensProvider', uri );
	const titles = ( lenses ?? [] ).map( l => l.command?.title );
	assert.ok( titles.includes( 'Debug test' ) );
	assert.ok( titles.includes( 'Profile test' ) );
	await vscode.commands.executeCommand( 'pebble.profileTest', uri.toString(), 'fine' );
};
