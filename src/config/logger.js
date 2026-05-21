import pino from "pino";
import env, { isProd } from "./env.js";

const logger = pino({
  level: env.LOG_LEVEL,
  base: { service: "huseni-hub-api", env: env.NODE_ENV },
  transport: isProd
    ? undefined
    : {
        target: "pino-pretty",
        options: { colorize: true, translateTime: "SYS:HH:MM:ss" },
      },
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      "*.password",
      "*.otp",
      "*.refreshToken",
      "*.accessToken",
    ],
    censor: "[REDACTED]",
  },
});

export default logger;
