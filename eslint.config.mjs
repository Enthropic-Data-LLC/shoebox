// SPDX-License-Identifier: GPL-3.0-or-later
import js from '@eslint/js';
import globals from 'globals';

export default [
  js.configs.recommended,
  { languageOptions: { ecmaVersion: 2024, globals: { ...globals.browser, ...globals.node } }, rules: { eqeqeq: ['error', 'smart'] } },
];
