import { z } from "zod";
import { isValidShareSlug } from "@/lib/slug";

// Share route schemas (SEC-08): create takes an owned diff id (UUID shape);
// revoke takes the slug itself. Strip-unknown is zod's default — hostile
// extra keys never survive.

export const ShareCreateSchema = z.object({
  diffId: z
    .string()
    .refine((v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v), {
      message: "diffId must be a UUID",
    }),
});

export const ShareRevokeSchema = z.object({
  slug: z.string().refine(isValidShareSlug, {
    message: "slug must be a 22-character share slug",
  }),
});
