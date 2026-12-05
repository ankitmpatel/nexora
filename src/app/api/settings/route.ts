import { z } from "zod";
import { HttpError, readJson, route } from "@/lib/api";
import { credentialProblem } from "@/lib/llm/models";
import { getPublicSettings, setSettings, SETTING_KEYS } from "@/lib/settings";

export const GET = route(async () => getPublicSettings());

const Body = z.partialRecord(z.enum(SETTING_KEYS), z.string().max(4000));

export const PUT = route(async (req: Request) => {
  const values = Body.parse(await readJson(req));
  for (const [key, value] of Object.entries(values)) {
    const problem = credentialProblem(key, value);
    if (problem) throw new HttpError(400, problem);
  }
  setSettings(values);
  return getPublicSettings();
});
