import { mediaExtension, PiFiError, SHA256_RE } from "@pifi/protocol";
import type { FastifyInstance } from "fastify";
import type { MediaService } from "../media.js";

/** `GET /api/sessions/:id/media/:sha256`: a transcript image, immutable by its hash. */
export function registerMediaRoutes(app: FastifyInstance, media: MediaService): void {
  app.get("/api/sessions/:id/media/:sha256", async (req, reply) => {
    const { id, sha256 } = req.params as { id: string; sha256: string };
    if (!SHA256_RE.test(sha256)) throw new PiFiError("invalid_request", "Invalid image hash");
    // Errors must not be cached; the success headers replace this.
    reply.header("Cache-Control", "no-store");
    const { bytes, mimeType } = await media.load(id, sha256);
    return reply
      .header("Content-Type", mimeType)
      .header("Content-Length", bytes.length)
      .header("Cache-Control", "private, max-age=31536000, immutable")
      .header("X-Content-Type-Options", "nosniff")
      .header("Content-Security-Policy", "default-src 'none'; sandbox")
      .header(
        "Content-Disposition",
        `inline; filename="image-${sha256.slice(0, 12)}.${mediaExtension(mimeType)}"`,
      )
      .send(bytes);
  });
}
