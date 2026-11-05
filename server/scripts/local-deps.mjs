// Until @harmoniclabs/pebble and @harmoniclabs/plutus-machine are published, the server installs
// them from tarballs packed in the sibling checkouts (`../../pebble`, `../../plutus-machine`):
// package.json has the `file:` dependency and the `file:` override.
//
// npm keeps an installed tarball for as long as its version is the same, so after changing
// either package run this: it builds and packs them again, makes npm forget the installed copies,
// and installs the new tarballs. A package whose version changed (0.6.0-dev0 to 0.6.0-dev1) is
// packed under its new name, and package.json follows it.
//
// usage: npm run local-deps [-- --no-build]   (--no-build: pack the dist as it is)
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const server = path.resolve( path.dirname( fileURLToPath( import.meta.url ) ), ".." );
const build = !process.argv.includes( "--no-build" );

/** the JSON file at `file`, and a writer keeping its indentation */
function jsonFile( file ) {
	const text = readFileSync( file, "utf8" );
	const indent = text.match( /^[ \t]+(?=")/m )?.[0] ?? "\t";
	return [ JSON.parse( text ), value => writeFileSync( file, JSON.stringify( value, null, indent ) + "\n" ) ];
}

const [ pkg, writePkg ] = jsonFile( path.join( server, "package.json" ) );
const local = [
	[ pkg.dependencies, "@harmoniclabs/pebble" ],
	[ pkg.overrides ?? {}, "@harmoniclabs/plutus-machine" ],
].filter( ([ specs, name ]) => typeof specs[ name ] === "string" && specs[ name ].startsWith( "file:" ) );

for( const [ specs, name ] of local ) {
	const tarball = path.resolve( server, specs[ name ].slice( "file:".length ) );
	const dir = path.dirname( tarball );
	if( build ) execSync( "npm run build", { cwd: dir, stdio: "inherit" } );
	const [{ filename }] = JSON.parse( execSync( "npm pack --json", { cwd: dir, encoding: "utf8" } ) );
	if( filename !== path.basename( tarball ) ) {
		specs[ name ] = "file:" + path.relative( server, path.join( dir, filename ) ).split( path.sep ).join( "/" );
		console.log( `${name}: ${specs[ name ]}` );
	}
	rmSync( path.join( server, "node_modules", name ), { recursive: true, force: true } );
}
writePkg( pkg );

const [ lock, writeLock ] = jsonFile( path.join( server, "package-lock.json" ) );
for( const [ , name ] of local ) delete lock.packages[ `node_modules/${name}` ];
writeLock( lock );

execSync( "npm install", { cwd: server, stdio: "inherit" } );
