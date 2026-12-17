const PIECE_BYTES = 64 * 1024;

/** Hands the bytes over in pieces, so the response leaves as a true stream
 * rather than one write the size of the whole file. Vercel caps buffered
 * function responses at 4.5 MB; a slide deck or an email carrying its
 * attachments easily outgrows that. */
export function streamInPieces(bytes: Uint8Array): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      controller.enqueue(bytes.subarray(offset, offset + PIECE_BYTES));
      offset += PIECE_BYTES;
      if (offset >= bytes.length) controller.close();
    },
  });
}
