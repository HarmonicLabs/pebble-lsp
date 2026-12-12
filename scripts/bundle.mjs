// Bundles the extension for its package: the client, the language server and the debug
// adapter, each one file with what it imports, the compiler included. No node_modules, nothing
// native: the package runs in VS Code's own runtime, on every system.
import { build } from 'esbuild';

const common = {
	bundle: true,
	platform: 'node',
	format: 'cjs',
	// VS Code 1.85 (package.json `engines`) runs Node.js 18
	target: 'node18',
	sourcemap: true,
	logLevel: 'warning',
};

await Promise.all([
	build({ ...common, entryPoints: [ 'client/src/extension.ts' ], outfile: 'client/dist/extension.js', external: [ 'vscode' ] }),
	build({ ...common, entryPoints: [ 'server/src/server.ts' ], outfile: 'server/dist/server.cjs' }),
	build({ ...common, entryPoints: [ 'server/src/debugAdapter.ts' ], outfile: 'server/dist/debugAdapter.cjs' }),
]);
