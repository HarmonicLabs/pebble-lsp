// node --test: failing pebble tests become diagnostics where they failed
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Compiler, createMemoryCompilerIoApi, testOptions, COMPILER_VERSION } from '@harmoniclabs/pebble';
import { testFailureDiagnostics } from '../out/testDiagnostics.js';

const SRC = [
	/*  1 */ 'function check( a: int ): int {',
	/*  2 */ '    assert a > 10 else "a too small";',
	/*  3 */ '    return a;',
	/*  4 */ '}',
	/*  5 */ 'function entry( a: int ): int {',
	/*  6 */ '    const b = check( a );',
	/*  7 */ '    return b + 1;',
	/*  8 */ '}',
	/*  9 */ 'test small() { assert entry( 5 ) == 6; }',
	/* 10 */ 'test fine() { assert entry( 20 ) == 21; }',
].join( '\n' );

async function runTests( src ) {
	const io = createMemoryCompilerIoApi({ sources: new Map([[ 'main.pebble', new TextEncoder().encode( src ) ]]), useConsoleAsOutput: false });
	const compiler = new Compiler( io, { ...testOptions, compilerVersion: COMPILER_VERSION } );
	return compiler.test({ entry: 'main.pebble', root: '/' });
}

test( 'a failing test is reported where it failed, with its callers', async () => {
	const results = await runTests( SRC );
	const diagnostics = testFailureDiagnostics( results, '/project' );
	assert.equal( diagnostics.length, 1 );
	const [ d ] = diagnostics;
	assert.equal( d.uri, pathToFileURL( path.resolve( '/project', 'main.pebble' ) ).toString() );
	// line 2, column 5 (zero-based: 1, 4): the assert in `check`
	assert.deepEqual( d.range.start, { line: 1, character: 4 } );
	assert.match( d.message, /^test small failed: / );
	assert.deepEqual( d.related.map( r => [ r.message, r.range.start.line + 1, r.range.start.character + 1 ] ), [
		[ 'at entry', 6, 15 ],
		[ 'at test small', 9, 23 ],
		[ 'test small', 9, 1 ],
	]);
});

test( 'passing tests give nothing', async () => {
	const results = await runTests( SRC.replace( 'entry( 5 ) == 6', 'entry( 15 ) == 16' ) );
	assert.deepEqual( testFailureDiagnostics( results, '/project' ), [] );
});
