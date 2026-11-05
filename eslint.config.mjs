/**
 * ESLint configuration for the project.
 * 
 * See https://eslint.style and https://typescript-eslint.io for additional linting options.
 */
// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import stylistic from '@stylistic/eslint-plugin';
import globals from 'globals';

export default tseslint.config(
	{
		ignores: [
			'**/.vscode-test',
			'**/out',
			'**/dist',
		]
	},
	js.configs.recommended,
	...tseslint.configs.recommended,
	// the scripts and the tests run in Node.js
	{
		files: [ '**/*.mjs', '**/*.cjs' ],
		languageOptions: { globals: globals.node },
	},
	{
		files: [ '**/*.cjs' ],
		languageOptions: { sourceType: 'commonjs' },
		rules: { '@typescript-eslint/no-require-imports': 'off' },
	},
	{
		plugins: {
			'@stylistic': stylistic,
		},
		rules: {
			'curly': 'warn',
			'@stylistic/semi': ['warn', 'always'],
			'@typescript-eslint/no-empty-function': 'off',
			'@typescript-eslint/naming-convention': [
				'warn',
				{
					'selector': 'import',
					'format': ['camelCase', 'PascalCase']
				}
			],
			'@typescript-eslint/no-unused-vars': [
				'error',
				{
					'argsIgnorePattern': '^_'
				}
			]
		}
	}
);