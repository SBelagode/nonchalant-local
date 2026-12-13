/**
 * See https://nitro.unjs.io/config for more information.
 */
export default defineNitroConfig({
	compatibilityDate: "2025-02-04",
	ignore: ["**/*.spec.*", "**/*.test.*"],
	// Local development only: a Node server bound to 127.0.0.1. No AWS deployment.
	preset: "node-server",
	srcDir: "src",
});
