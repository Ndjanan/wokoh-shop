import { describe, expect, it } from "vitest";
import { matchIntent } from "../../apps/api/src/engine/lexicon";
import { normalize } from "../../apps/api/src/engine/text";
import examples from "./fixtures/lexicon_examples.json";

describe("lexique français / camerounais / pidgin", () => {
  for (const [intent, phrases] of Object.entries(examples as Record<string, string[]>)) {
    for (const p of phrases) it(`« ${p} » → ${intent}`, () => expect(matchIntent(normalize(p))).toBe(intent));
  }
  it("un message ordinaire n'est pas pris pour une commande STOP", () => {
    expect(matchIntent(normalize("Je cherche une robe pour dimanche"))).not.toBe("stop");
  });
});
