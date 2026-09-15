/** Remove model-emitted follow-up widgets from display text, preserving the stored Markdown. */
export function stripGeneratedArtifacts(text: string): string {
  return text
    .replace(/<ElicitationsGroup\b[^>]*>[\s\S]*?<\/ElicitationsGroup\s*>/gi, "")
    .replace(/<Elicitation\b[^>]*>[\s\S]*?<\/Elicitation\s*>/gi, "")
    .replace(/<\/?(?:ElicitationsGroup|Elicitation)\b[^>]*\/?\s*>/gi, "");
}
