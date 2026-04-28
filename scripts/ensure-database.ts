import "dotenv/config";
import postgres from "postgres";

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  console.error("DATABASE_URL is required");
  process.exit(1);
}

const url = new URL(databaseUrl);
const databaseName = url.pathname.replace(/^\//, "");

if (!/^[a-zA-Z0-9_]+$/.test(databaseName)) {
  console.error(`Unsafe database name: ${databaseName}`);
  process.exit(1);
}

url.pathname = "/postgres";

const sql = postgres(url.toString(), { max: 1 });

try {
  const rows = await sql<{ exists: boolean }[]>`
    select exists(select 1 from pg_database where datname = ${databaseName}) as exists
  `;

  if (!rows[0]?.exists) {
    await sql.unsafe(`create database ${databaseName}`);
    console.log(`Created database ${databaseName}`);
  } else {
    console.log(`Database ${databaseName} already exists`);
  }
} finally {
  await sql.end({ timeout: 5 });
}
