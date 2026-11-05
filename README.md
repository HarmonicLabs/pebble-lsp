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

A VS Code Language Server Protocol (LSP) extension for the Pebble programming language, providing comprehensive language support including syntax highlighting, diagnostics, and intelligent code features.

## Features

### ✅ Implemented Features

#### Language Support

- **Syntax Highlighting**: Complete TextMate grammar for Pebble language syntax
- **Language Configuration**: Proper bracket matching, auto-closing pairs, and comment support
- **File Association**: Automatic detection of `.pebble` files

#### LSP Features

- **Diagnostics**: Real-time error reporting and syntax validation
  - Compilation errors with detailed messages
  - Error ranges and positions
  - Related information and emit stack traces

- **Run Tests** (`Pebble: Run Tests` in the command palette): runs the `test` blocks of the
  open file and underlines each failing test where it failed, in whichever file that is
  (the compiler's source maps say which line of the Pebble source failed). The diagnostic's
  related information lists the open calls and the test itself; editing a file clears its
  test diagnostics until the next run.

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
  adapter (`server/out/debugAdapter.js`) speaks the Debug Adapter Protocol over stdio and runs
  with the system Node, like the server; any DAP client can start it.

- **Document Highlighting**: Highlights related code elements when cursor is positioned on:
  - Function declarations and their body statements
  - Control flow statements (if, for, while, etc.)
  - Assert and fail statements
  - All statement types within function bodies

- **Hover Information**: Contextual information when hovering over:
  - If statements
  - Variable declarations  
  - Loop statements (for, for-of, while)
  - Control flow (return, break, continue)
  - Block statements
  - Assert and fail statements
  - Test statements
  - Match statements
  - Import/export statements
  - Function and struct declarations
  - All other Pebble statement types

- **Code Completion**: Coming soon
- **Go to Definition**: Coming soon

### 📋 Supported Statement Types

The LSP recognizes and provides features for all Pebble statement types:
- Import/Export statements (`import`, `export`, `export *`)
- Variable declarations (`var`)
- Control flow (`if`, `for`, `for-of`, `while`, `return`, `break`, `continue`)
- Function and struct declarations
- Block statements
- Test and assertion statements (`test`, `assert`, `fail`)
- Match statements
- Expression statements
- Using statements
- Type implementation statements

### ⚙️ Language Configuration

- **Comments**: Line comments (`//`) and block comments (`/* */`)
- **Brackets**: Auto-matching for `{}`, `[]`, `()`, and `${}`
- **Auto-closing Pairs**: Automatic closing of brackets, quotes, and template literals
- **Auto-surrounding Pairs**: Smart surrounding of selected text
- **Folding**: Code folding support for blocks and comments

## Running the extension

1. Run the command: `npm install`
2. Go to "Run and Debug" in VS Code and press "play" on the job "Launch Extension"
3. A new window will open and you should open the folder with the examples and select on .pebble file from there

## Architecture

The extension consists of two main components:

### Client (`client/src/extension.ts`)
- VS Code extension entry point
- Manages the Language Server Protocol client
- Handles activation/deactivation lifecycle
- Configures document selectors for `.pebble` files

### Server (`server/src/server.ts`)
- LSP server implementation using `@harmoniclabs/pebble` compiler
- Provides real-time diagnostics through AST compilation
- Implements hover, highlighting, and completion features
- Handles all LSP protocol communications

### Debug adapter (`server/src/debugAdapter.ts`, `server/src/debugSession.ts`)
- Debug Adapter Protocol over stdio, started by the client for `pebble` launch configurations
- Compiles the project with debug information (`Compiler.debugTest` / `Compiler.debugScript`
  of `@harmoniclabs/pebble`) and serves the recorded steps

## Development

### Unpublished dependencies

Until `@harmoniclabs/pebble` 0.6.0 and `@harmoniclabs/plutus-machine` 3.1.0 are on npm, the server
installs them from tarballs packed in the checkouts of `pebble` and `plutus-machine` next to this
one, on their `pebble-0.6.0` branches (`server/package.json`: a `file:` dependency and a `file:`
override). Pack them and install the server with

```bash
cd server && npm run local-deps
```

and run it again after changing either: npm keeps an installed tarball while its version stays the
same.

### Running the extension

1. Run the command: `npm install`
2. Go to "Run and Debug" in VS Code and press "play" on the job "Launch Extension"
3. A new window will open and you should open the folder with the examples and select on .pebble file from there