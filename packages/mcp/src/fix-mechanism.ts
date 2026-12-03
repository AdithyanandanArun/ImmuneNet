type BugSummary = { symptom: string; context?: string; rootCause?: string };

const work = /\b(?:requests?|fetch(?:es)?|load(?:er|s)?|reloads?|refresh(?:es)?|jobs?|tasks?|promises?|invocations?)\b/i;
const duplicate = /\b(?:duplicate[ds]?|overlapping|redundant|coalesc\w*|deduplicat\w*|more than one|(?:every|each) (?:\w+ ){0,3}(?:read|call|caller|request)|multiple (?:loader |background )?(?:calls|loads|fetches|reloads|refreshes|requests))\b/i;
const invalidation = /\b(?:invalidat\w*|clear(?:ed|ing)?|reset|expir\w*|supersed\w*|cancel\w*)\b/i;
const late = /\b(?:in[- ]flight|pending|earlier|older|afterwards|(?:original|previous) (?:request|load)|complet\w*|settl\w*)\b/i;
const applied = /\b(?:repopulat\w*|overwrit\w*|publish\w*|writ(?:e|es|ing|ten)|stor(?:e|es|ing|ed)|commit\w*|appl(?:y|ies|ied|ying)|visible again)\b/i;

function asyncFailure(text: string) {
  if (!work.test(text)) return undefined;
  const repeatedWork = duplicate.test(text);
  const obsoleteCompletion = invalidation.test(text) && late.test(text) && applied.test(text);
  if (repeatedWork === obsoleteCompletion) return undefined;
  return repeatedWork ? "repeated-work" : "obsolete-completion";
}

function identifiedFailure({ symptom, context, rootCause }: BugSummary) {
  // Supporting context can mention a second bug. Prefer the reported failure when it is specific.
  return asyncFailure(symptom) ?? asyncFailure([symptom, context, rootCause].filter(Boolean).join("\n"));
}

export function compatibleFixMechanism(query: BugSummary) {
  const mechanism = identifiedFailure(query);
  return (fix: BugSummary) => {
    if (mechanism === undefined) return true;
    const candidate = identifiedFailure(fix);
    return candidate === undefined || candidate === mechanism;
  };
}

function describesRefreshCoalescing({ symptom, rootCause, resolution }: BugSummary & { resolution: string }) {
  return identifiedFailure({ symptom, rootCause }) === "repeated-work" &&
    /\bbackground\b/i.test(`${symptom} ${rootCause ?? ""}`) &&
    /\b(?:in[- ]flight|pending|unsettled)\b/i.test(resolution) &&
    /\b(?:per[- ]\w+|keyed by)\b/i.test(resolution) &&
    /\b(?:map|registry)\b/i.test(resolution) &&
    /\b(?:finally|settles?|completion)\b/i.test(resolution);
}

export function sameKnownResolution(
  left: BugSummary & { resolution: string },
  right: BugSummary & { resolution: string },
) {
  return describesRefreshCoalescing(left) && describesRefreshCoalescing(right);
}
