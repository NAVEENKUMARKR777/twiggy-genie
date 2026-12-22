/**
 * A request with nothing to act on: no dish, cuisine, restaurant, budget or diet, only "something
 * nice" or "I'm hungry". Genie answers these in code with one question that offers real, safe
 * options, because left to the model the same message was sometimes asked about and sometimes
 * ordered at random. The patterns are deliberately narrow: any concrete word makes it a request
 * to act on.
 */

const FILLER = /\b(?:please|pls|plz|genie|hey|hi|hello|yaar|bhai|ji|now|abhi|today)\b/g;

const VAGUE: RegExp[] = [
  /^(?:i ?(?:'| a)?m |i am )?(?:so |very |really |super )?(?:hungry|starving)$/,
  /^(?:(?:get|find|order|bring) me |suggest |recommend |give me |i want |i'd like |i would like )?(?:something|anything) (?:nice|good|tasty|yummy|delicious|different|interesting|special)$/,
  /^(?:something|anything) (?:nice |good |tasty )?to (?:eat|order)$/,
  /^(?:what should i (?:eat|order|have)|what can i (?:eat|order)|suggest something|recommend something|feed me|food)$/,
  /^kuch (?:accha|achha|acha|achchha|badhiya|badiya|tasty|khaas|khas|mast|special)(?: sa)?(?: khana| khilao| khila do| chahiye| mangwao| mangwa do| order karo| order kar do)?$/,
  /^(?:mujhe )?(?:bahut |bohot )?bh?ookh? lagi(?: hai)?$/,
  /^kya (?:khaun|khaoon|khayen|khaye|order karun|order karoon)$/,
];

/** Whether `text` (already romanized) asks for food without naming anything to act on. */
export function isVagueRequest(text: string): boolean {
  const t = text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^a-z0-9' ]+/g, " ")
    .replace(FILLER, " ")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > 0 && VAGUE.some((re) => re.test(t));
}
