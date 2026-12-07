export interface VoiceFinalResult {
  isFinal: boolean;
  0?: { transcript?: string };
}

/** Web Speech exposes a cumulative result list; track final indexes per recognizer session. */
export class VoiceFinalResultCollector {
  private readonly processedIndexes = new Set<number>();
  private readonly transcripts = new Map<number, string>();

  add(results: ArrayLike<VoiceFinalResult>): void {
    for (let index = 0; index < results.length; index += 1) {
      if (this.processedIndexes.has(index)) continue;
      const result = results[index];
      if (!result?.isFinal) continue;
      this.processedIndexes.add(index);
      const transcript = result[0]?.transcript;
      if (typeof transcript === 'string' && transcript.trim()) {
        this.transcripts.set(index, transcript.trim());
      }
    }
  }

  getTranscript(): string {
    return [...this.transcripts.entries()]
      .sort(([left], [right]) => left - right)
      .map(([, transcript]) => transcript)
      .join(' ')
      .trim();
  }
}
