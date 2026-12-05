
import knex, { type Knex } from "knex";
import {
  loadEnvironment,
  parsePort,
  type Environment,
} from "./env";

export function readDatabaseConfig(
  environment: Environment
): Knex.Config {
  const requiredFields = [
    "DB_HOST",
    "DB_NAME",
    "DB_USER",
    "DB_PASSWORD",
  ] as const;

  for (const field of requiredFields) {
    if (!environment[field]?.trim()) {
      throw new Error(
        `Missing database configuration: ${field}`
      );
    }
  }

  return {
    client: "mysql2",

    connection: {
      host: environment.DB_HOST,
      port: parsePort(
        environment.DB_PORT,
        3306,
        "DB_PORT"
      ),
      database: environment.DB_NAME,
      user: environment.DB_USER,
      password: environment.DB_PASSWORD,

      // Do not allow multiple SQL statements per call.
      multipleStatements: false,

      // Use UTC when reading/writing date-time values.
      timezone: "Z",

      // Preserve large integer values.
      supportBigNumbers: true,
      bigNumberStrings: true,

      // Keep DECIMAL values as strings, not floating-point.
      decimalNumbers: false,
    },

    pool: {
      min: 0,
      max: 10,
    },

    acquireConnectionTimeout: 10000,
  };
}

let database: Knex | undefined;

// Creates a reusable Knex pool when first needed.
export function getDatabase(): Knex {
  if (!database) {
    database = knex(
      readDatabaseConfig(loadEnvironment())
    );
  }

  return database;
}

// Closes the pool, useful after connection tests.
export async function closeDatabase(): Promise<void> {
  if (database) {
    await database.destroy();
    database = undefined;
  }
}
