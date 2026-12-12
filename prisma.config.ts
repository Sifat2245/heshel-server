import "dotenv/config";
import { defineConfig } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  datasource: {
    // Migrations use the direct connection. The runtime adapter uses DATABASE_URL separately.
    url: process.env.DIRECT_URL || process.env.DATABASE_URL,
  },
});
