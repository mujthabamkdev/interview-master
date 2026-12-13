/** Intentional paste only: never fetch a URL, execute HTML or infer candidate facts. */
export function previewJobCapture(text: string, sourceUrl = '') {
  if (typeof text !== 'string' || text.length > 12000) throw new Error('Paste up to 12,000 characters of job text.');
  const jobDescription = text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (!jobDescription) throw new Error('Paste the job description you intentionally selected.');
  let url: string | undefined;
  if (sourceUrl.trim()) {
    if (sourceUrl.length > 2000) throw new Error('Use a source URL of up to 2,000 characters.');
    try {
      const parsed = new URL(sourceUrl.trim());
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error();
      url = parsed.href;
    } catch { throw new Error('Use an HTTP(S) source URL without credentials.'); }
  }
  return { jobDescription, source: { kind: 'manual' as const, label: 'Candidate-pasted job text; reviewed without automatic extraction', ...(url ? { url } : {}) } };
}
