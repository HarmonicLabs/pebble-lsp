<p align="center">
  <img width="70%" src="./assets/header.png" align="center"/>
  <p align="center">A simple, yet rock solid, functional language with an imperative bias, targeting UPLC</p>

  <p align="center">
    <a href="https://twitter.com/hlabs_tech">
      <img src="https://img.shields.io/twitter/follow/hlabs_tech?style=for-the-badge&logo=twitter" />
    </a>
    <a href="https://twitter.com/MicheleHarmonic">
      <img src="https://img.shields.io/twitter/follow/MicheleHarmonic?style=for-the-badge&logo=twitter" />
    </a>
  </p>
</p>

# Pebble LSP

Language support for [Pebble](https://github.com/HarmonicLabs/pebble) in VS Code: diagnostics,
hover, navigation, rename, completion, tests, profiler and a debugger.

Every answer comes from the Pebble compiler (`@harmoniclabs/pebble`), the one that compiles your
contracts: the editor says what `pebble compile` says.

## Features

- **Diagnostics** as you type: errors and warnings, each in the file it is in. A file importing
  one with errors gets a note on that import. Incomplete text is checked as well: an error in one
  statement leaves the rest of the file checked, and typed.
- **Hover**: the type of an expression; a declaration's signature, and its doc comment.
- **Go to definition**, through imports and re-exports.
- **Find references** and **highlights**, across the files of the project.
- **Rename** every reference in the project. A rename is checked before it is applied: one that
  would make an error (a name already declared there) is refused, with that error.
- **Completion**:
  - the names visible where you type;
  - after a `.`, the members of the value's type, also while the statement does not compile yet;
  - after `this.` in a contract, its params;
  - in `const { … } = context`, the fields of that contract method's context;
  - in `import { … }`, what the file exports;
  - after `:`, types.
- **Signature help** in calls.
- **Outline** (document symbols) and **workspace symbols**.
- **Semantic highlighting**: names colored by what they name (a struct, a field, a parameter).
- **Quick fix**: import a name that another file of the project exports.
- **Run Tests** (`Pebble: Run Tests` in the command palette): runs the `test` blocks of the
  open file and underlines each failing test where it failed, in whichever file that is
  (the compiler's source maps say which line of the Pebble source failed). The diagnostic's
  related information lists the open calls and the test itself; editing a file clears its
  test diagnostics until the next run.
- **Profiler** (`Profile test` lens above every `test`, or `Pebble: Profile Test` in the command
  palette): profiles the test with the compiler's streaming profiler and prints CPU, memory, fee
  estimates, builtins vs CEK overhead, hot lines and script-size breakdown in the `Pebble Profiler`
  output channel.
- **Debugger** (`pebble` debug type): steps through a test, or a script evaluation buildooor
  saved, statement by statement, **forwards and backwards** (Step Back, Reverse Continue), with
  the variables' names, types and values:
  - a **Debug test** lens above every `test` (or `Pebble: Debug Test`, or F5 with the cursor
    in a test); breakpoints on statements; the failing statement stops as an exception;
  - **Variables**: the statement's scope (Locals, and Outer for a closure's captures), values
    decoded with their Pebble types (`TxOutRef{ id: #…, index: 0 }`); hover or watch a
    variable, or a field of it (`tx.inputs[0]`);
  - the steps follow the source order; a loop iteration shows as its own frame;
  - to replay a failed transaction, save it with buildooor's `saveFailedEvaluations` and launch:

    ```json
    { "type": "pebble", "request": "launch", "name": "Replay",
      "file": "${workspaceFolder}/pebble.config.json", "evaluation": "failed/spend-0-470f22571c405a0a.json" }
    ```

  The whole evaluation is recorded before the first stop, so going back costs nothing. The
  adapter speaks the Debug Adapter Protocol over stdio; any DAP client can start it.
- **Syntax highlighting** (a TextMate grammar) and the language configuration: comments,
  brackets, auto-closing pairs, folding.

A file belongs to the project of the nearest `pebble.config.json`, whose options it is checked
with. References, rename, workspace symbols and the import quick fix read every `.pebble` file of
the project (`node_modules`, the output folder and hidden folders aside).

## Requirements

VS Code 1.85 or later, nothing else. The extension carries the compiler, and runs on Linux,
macOS and Windows without Node.js.

## Development

### Running the extension

1. `npm install`
2. In VS Code, "Run and Debug": "Launch Extension" (it builds the bundles first)
3. In the new window, open a Pebble project, such as the examples of the Pebble repository

### Tests

`npm test`: the TextMate grammar's scope tests (`syntaxes/tests`), then the server's (`server/test`),
which drive the built server over stdio as VS Code does.

`npm run test:integration`: the extension as its package ships it (run `npm run bundle` first), in
a VS Code downloaded into `.vscode-test`. It needs a display; on Linux without one,
`xvfb-run -a npm run test:integration`.

## Architecture

- **Client** (`client/src/extension.ts`): starts the language server and the debug adapter, both
  in VS Code's own runtime; the "Debug test" and "Profile test" lenses and the `Pebble: Run Tests`
  and `Pebble: Profile Test` commands.
- **Server** (`server/src`), on the compiler's `check()`:
  - `workspace.ts`: the open documents over the disk, checks that know which files (and which
    versions) they read, so they are reused until one changes, and the projects;
  - `diagnostics.ts`: pushed only, each to its file;
  - `hover.ts`, `navigation.ts` (definition, references, highlights, rename), `completion.ts`
    (completion, signature help), `outline.ts` (symbols, semantic tokens), `codeActions.ts`;
  - `server.ts`: the connection.
- **Debug adapter** (`server/src/debugAdapter.ts`, `server/src/debugSession.ts`): the Debug
  Adapter Protocol over stdio. It compiles with debug information (`Compiler.debugTest`,
  `Compiler.debugScript`) and serves the recorded steps.
- **Package**: `npm run bundle` makes one file each of the client, the server and the adapter
  (`client/dist`, `server/dist`), and `npm run package` the `.vsix`, with nothing native in it.
