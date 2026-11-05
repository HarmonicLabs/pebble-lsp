import * as path from 'path';
import { pathToFileURL } from 'url';
import type { TestResult } from '@harmoniclabs/pebble';

/** zero-based, as LSP positions */
export interface LspRange {
	start: { line: number; character: number };
	end: { line: number; character: number };
}

export interface TestFailureDiagnostic {
	uri: string;
	range: LspRange;
	message: string;
	/** callers of the failing code, innermost first, then the test itself */
	related: { uri: string; range: LspRange; message: string }[];
}

/** `{ source, line, column, endLine, endColumn }`, 1-based, from a test's source map */
interface Located {
	source: string;
	line: number;
	column: number;
	endLine: number;
	endColumn: number;
}

/**
 * One diagnostic per failing test, where it failed: the location `pebble test` found with the
 * program's source map, or the test's declaration when the failure has none.
 *
 * @param root the directory the tests were compiled from; locations are relative to it
 */
export function testFailureDiagnostics( results: readonly TestResult[], root: string ): TestFailureDiagnostic[]
{
	const diagnostics: TestFailureDiagnostic[] = [];
	for( const r of results )
	{
		if( r.passed || r.skippedReason ) continue;

		const failed = r.iterations[ r.iterations.length - 1 ];
		const error = failed?.error;
		const declaration = declarationOf( r, root );

		const inputs = failed?.inputs && failed.inputs.length > 0
			? ` (inputs: ${failed.inputs.map( i => `${i.name}=${renderValue( i.value )}` ).join( ', ' )})`
			: '';
		const message = `test ${r.name} failed: ${error?.msg ?? 'evaluation failed'}${inputs}`;

		const related: TestFailureDiagnostic['related'] = [];
		for( const frame of ( error?.stack ?? [] ).slice( 1 ) )
		{
			if( frame.location === undefined ) continue;
			related.push({ ...toLsp( frame.location, root ), message: `at ${frame.functionName ?? '<unknown>'}` });
		}

		if( error?.location !== undefined )
		{
			if( declaration !== undefined ) related.push({ ...declaration, message: `test ${r.name}` });
			diagnostics.push({ ...toLsp( error.location, root ), message, related });
		}
		else if( declaration !== undefined )
		{
			diagnostics.push({ ...declaration, message, related });
		}
	}
	return diagnostics;
}

function toLsp( loc: Located, root: string ): { uri: string; range: LspRange }
{
	return {
		uri: pathToFileURL( path.resolve( root, loc.source ) ).toString(),
		range: {
			start: { line: loc.line - 1, character: loc.column - 1 },
			end: { line: loc.endLine - 1, character: loc.endColumn - 1 },
		},
	};
}

/** the test's own declaration; its range holds the source, which knows lines and columns */
function declarationOf( r: TestResult, root: string ): { uri: string; range: LspRange } | undefined
{
	// a compiler `SourceRange`: its source counts lines (1-based) and the column of the last line asked
	const range = r.range as { start: number; end: number; source?: { lineAt?( offset: number ): number; columnAt(): number } } | undefined;
	const source = range?.source;
	if( range === undefined || source?.lineAt === undefined || !( range.start >= 0 ) ) return undefined;
	const startLine = source.lineAt( range.start );
	const startColumn = source.columnAt();
	const endLine = source.lineAt( range.end );
	const endColumn = source.columnAt();
	const file = path.isAbsolute( r.sourceFile ) ? r.sourceFile : path.resolve( root, r.sourceFile );
	return {
		uri: pathToFileURL( file ).toString(),
		range: {
			start: { line: startLine - 1, character: startColumn - 1 },
			end: { line: endLine - 1, character: endColumn - 1 },
		},
	};
}

function renderValue( v: unknown ): string
{
	if( typeof v === 'bigint' ) return v.toString();
	if( v instanceof Uint8Array ) return '#' + Array.from( v ).map( b => b.toString( 16 ).padStart( 2, '0' ) ).join( '' );
	return String( v );
}
