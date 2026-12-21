import type { NextConfig } from "next";

const API_URL = process.env.API_URL ?? "http://localhost:4000";

// The browser calls /api on this origin and Next forwards it, so the server needs no CORS.
const config: NextConfig = {
  // Set by the Dockerfile: a small build that runs without node_modules.
  output: process.env.NEXT_OUTPUT === "standalone" ? "standalone" : undefined,
  // The new chat page used to live here. Without this, "new" would be read as a chat id.
  redirects: async () => [{ source: "/new", destination: "/", permanent: false }],
  rewrites: async () => [{ source: "/api/:path*", destination: `${API_URL}/api/:path*` }],
};

export default config;
