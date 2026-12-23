import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// 1430: the port tauri.conf.json's devUrl names (the app before Next has 1420)
export default defineConfig({ plugins: [react()], clearScreen: false, server: { port: 1430, strictPort: true } });
