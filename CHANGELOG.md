# Changelog

## 0.6.4

The language server is rebuilt on the Pebble 0.6.4 compiler: every answer comes from `check()`, its
types and its symbol index, for the files of the whole project.

### New

- **Go to definition**, **find references** and **highlights** of any name: through imports and
  re-exports, across the project.
- **Rename** across the project, checked first: a rename that would make an error is refused.
- **Completion** of the names visible where you type, the members of a value's type after a `.`
  (also in a statement that does not compile yet), a contract's params after `this.`, the fields
  of a contract method's `context`, the exports of a file in an `import`, types after `:`.
- **Signature help**, **workspace symbols**, and an **import quick fix** for a name another file
  of the project exports.
- **Run Tests**, **Profile Test** (CPU, memory, fee, hot lines and script-size breakdown via
  `Compiler.profileTest`, with a **Profile test** lens above every `test`), and the **debugger**
  (see the README).
- The grammar has `test`, `via`, `guard`, `top`, `nested`, `when`, `is`, `case`, `runtime`,
  `untagged`, `redeemerof`, and destructuring `using { ... } = ...`.
- Bundled with `@harmoniclabs/pebble` `0.6.4` (Windows path support, top-level `using`, integer
  `match`/`case`, `fail` expression arms, V3 optimizations and streaming profiler).

### Fixed

- An error in an imported file was underlined in the open file, at the same offsets, and not
  in the file it was in. Each diagnostic now goes to its own file, and the import gets a note.
- Hover and semantic tokens could show the types of another file of the project.
- Every diagnostic was delivered twice (pushed, and pulled): they are only pushed now.
- Rename, definition and references went by name: renaming a parameter renamed every name like
  it in the file, and renaming an imported function from a file importing it changed that file
  only, breaking the import.
- No types at all while a statement was incomplete: completion fell back to guesses exactly
  while typing.
- Unsaved changes to other open files were ignored, and a change to an imported file did not
  check again the files importing it.
- The extension worked only on Linux x64, with Node.js on the PATH: it shipped native binaries
  and started the server with the system `node`. It now carries no native code and runs in
  VS Code's own runtime, on every system; the package is 1.3 MB instead of 25 MB.
