// The integration tests, in a real VS Code: the extension as `npm run bundle` builds it (the
// bundles the package ships), on the fixture project. VS Code is downloaded once into
// .vscode-test. It needs a display; on Linux without one: xvfb-run -a npm run test:integration
import path from 'node:path';
import os from 'node:os';
import { mkdtempSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runTests } from '@vscode/test-electron';

const here = path.dirname( fileURLToPath( import.meta.url ) );

// Running inside VS Code's integrated terminal inherits ELECTRON_RUN_AS_NODE=1,
// which prevents the downloaded VS Code binary from launching as Electron.
delete process.env.ELECTRON_RUN_AS_NODE;

try {
	const code = await runTests({
		extensionDevelopmentPath: path.resolve( here, '..', '..' ),
		extensionTestsPath: path.join( here, 'suite', 'index.cjs' ),
		launchArgs: [
			path.join( here, 'fixture' ),
			'--disable-extensions',
			'--user-data-dir', mkdtempSync( path.join( os.tmpdir(), 'pebble-lsp-test-' ) ),
		],
	});
	process.exit( code );
} catch( error ) {
	console.error( error );
	process.exit( 1 );
}
