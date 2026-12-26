// TurboLND delivers normal stream termination through onError, including during
// daemon shutdown. This does not establish whether an in-flight operation succeeded.
export function isLndStreamClosed(error: unknown): boolean {
  const message = error instanceof Error ? error.message : error;
  return (
    message === "EOF" ||
    message === "error reading from server: EOF" ||
    message === "rpc error: code = Unknown desc = EOF" ||
    message === "channel event store shutting down"
  );
}
