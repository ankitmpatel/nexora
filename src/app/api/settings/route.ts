import { z } from "zod";
import { readJson, route } from "@/lib/api";
import { getPublicSettings, setSettings, SETTING_KEYS } from "@/lib/settings";

export const GET = route(async () => getPublicSettings());

const Body = z.partialRecord(z.enum(SETTING_KEYS), z.string().max(4000));

export const PUT = route(async (req: Request) => {
  setSettings(Body.parse(await readJson(req)));
  return getPublicSettings();
});
