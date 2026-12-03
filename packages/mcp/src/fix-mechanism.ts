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

// These safeguards change which requests run or which results may be published.
const refreshSafeguards = [
  /\b(?:deadlines?|time[- ]?outs?|abort\w*|cancel\w*|invalidat\w*|expir\w*|generation\w*)\b/i,
  /\b(?:back[- ]?off|throttl\w*|(?:rate|concurrency|refresh)[- ]limit(?:s|ing|ed)?|limit(?:s|ing)? concurrent)\b/i,
  /\b(?:retr(?:y|ies|ying) (?:automatically|after|up to|failed)|(?:automatic|bounded|(?:max(?:imum)? )?\d+) retr(?:y|ies))\b/i,
  /\b(?:discard|drop|ignore|reject)\w* (?:\w+ ){0,3}(?:stale|late|obsolete)\b/i,
];

export function compareKnownResolutions(
  left: BugSummary & { resolution: string },
  right: BugSummary & { resolution: string },
) {
  if (!describesRefreshCoalescing(left) || !describesRefreshCoalescing(right)) return undefined;
  const normalize = (text: string) => text.trim().replace(/\s+/g, " ");
  if (normalize(left.resolution) === normalize(right.resolution)) return "equivalent";
  if (refreshSafeguards.some(pattern => pattern.test(left.resolution) || pattern.test(right.resolution))) {
    return "distinct";
  }
  return "equivalent";
}
