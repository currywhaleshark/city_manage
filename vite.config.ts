import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  build: {
    target: "es2020",
    rolldownOptions: {
      output: {
        codeSplitting: {
          // the glTF loader is only used by the build mode, so it stays in that mode's chunk
          groups: [{ name: "three", test: /node_modules[\\/]three[\\/](?!examples[\\/]jsm[\\/]loaders)/ }],
        },
      },
    },
  },
});
