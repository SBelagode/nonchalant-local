export default {
	preset: "ts-jest",
	testEnvironment: "node",
	roots: ["<rootDir>/src"],
	testMatch: ["**/__tests__/**/*.ts", "**/?(*.)+(spec|test).ts"],
	moduleNameMapper: {
		"^~/(.*)$": "<rootDir>/src/$1",
	},
	collectCoverageFrom: [
		"src/utils/**/*.ts",
		"!src/utils/**/*.spec.ts",
		"!src/utils/**/*.test.ts",
		"!src/utils/backfill-*.ts",
		"!src/utils/check-image-url-errors.ts",
		"!src/utils/get-caption-examples.ts",
		"!src/utils/get-community-contexts.ts",
		"!src/utils/get-sidechat-posts.ts",
		"!src/utils/get-student-brain-output.ts",
		"!src/utils/get-terms.ts",
		"!src/utils/make-pipeline-step-request.ts",
		"!src/utils/normalize-image.ts",
		"!src/utils/resize-image.ts",
		"!src/utils/update-community-contexts.ts",
		"!src/utils/update-image-embeddings.ts",
	],
	coverageThreshold: {
		global: {
			branches: 100,
			functions: 100,
			lines: 100,
			statements: 100,
		},
	},
	setupFiles: ["<rootDir>/jest.setup.js"],
	moduleFileExtensions: ["ts", "tsx", "js", "jsx", "json", "node"],
	transform: {
		"^.+\\.tsx?$": [
			"ts-jest",
			{
				tsconfig: "tsconfig.json",
			},
		],
	},
};
