import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

const { configs: jsConfigs } = js;

export default defineConfig({
	ignores: [
		"**/.nitro/**",
		"**/.sst/**",
		"sst.config.ts",
		"sst-env.d.ts",
		"**/*.d.ts",
		"**/.output/**",
	],
	files: ["src/**/*.{ts,js}"],
	languageOptions: {
		globals: globals.node,
	},
	plugins: {
		"@typescript-eslint": tseslint.plugin,
	},
	rules: {
		"eol-last": "error",
		"@typescript-eslint/no-unused-vars": ["error"],
		"@typescript-eslint/no-explicit-any": ["error"],
		"max-len": ["error", { code: 100 }],
	},
	extends: [jsConfigs.recommended, ...tseslint.configs.recommended],
});
