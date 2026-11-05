import { defaultOptions, COMPILER_VERSION } from '@harmoniclabs/pebble';
import type { CompilerIoApi } from '@harmoniclabs/pebble';
import * as path from 'path';
import * as fs from 'fs';

/** the nearest `pebble.config.json` at or above `documentPath`'s directory, if any */
export function findProjectConfig( documentPath: string ): string | undefined {
	let dir = path.dirname( documentPath );
	for( let depth = 0; depth < 64; depth++ ) {
		const file = path.join( dir, 'pebble.config.json' );
		if( fs.existsSync( file ) ) return file;
		const parent = path.dirname( dir );
		if( parent === dir ) break;
		dir = parent;
	}
	return undefined;
}

/** the project a document belongs to: the directory of its `pebble.config.json`, else its own */
export function projectRootOf( documentPath: string ): string {
	const config = findProjectConfig( documentPath );
	return config !== undefined ? path.dirname( config ) : path.dirname( documentPath );
}

/**
 * The options of the project a document belongs to: its nearest `pebble.config.json`, merged
 * over the defaults as the CLI does (e.g. `targetPlutusVersion`, `encodingStrategy`). The
 * compiler version stays this server's: a project pinning another must still be checked.
 */
export function projectCompilerOptions( documentPath: string ) {
	let config: Record<string, unknown> = {};
	const file = findProjectConfig( documentPath );
	if( file !== undefined ) {
		try {
			const parsed = JSON.parse( fs.readFileSync( file, 'utf-8' ) );
			if( parsed && typeof parsed === 'object' && !Array.isArray( parsed ) ) config = parsed;
		} catch {
			// one that does not parse: the defaults (the editor's JSON support shows why it does not)
		}
	}
	const optimizations = config.uplcOptimizations;
	return {
		...defaultOptions,
		...config,
		uplcOptimizations: {
			...defaultOptions.uplcOptimizations,
			...( optimizations && typeof optimizations === 'object' ? optimizations : {} ),
		},
		compilerVersion: COMPILER_VERSION,
	};
}

/** reads (and lists) the files on disk; writes nothing */
export function createFsCompilerIoApi(): CompilerIoApi {
	return {
		stdout: { write() {} },
		stderr: { write() {} },
		readFile: ( filename: string, baseDir: string ) => {
			const full = path.isAbsolute( filename ) ? filename : path.resolve( baseDir ?? '.', filename );
			try { return fs.readFileSync( full, 'utf-8' ); }
			catch { return undefined; }
		},
		writeFile: () => {},
		exsistSync: ( filename: string ) => fs.existsSync( filename ),
		listFiles: ( dirname: string, _baseDir: string ) => {
			try { return fs.readdirSync( dirname ); }
			catch { return undefined; }
		},
		reportDiagnostic: () => {},
	};
}
