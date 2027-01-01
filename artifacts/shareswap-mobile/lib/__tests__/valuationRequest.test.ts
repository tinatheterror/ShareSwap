import { createValuationRequests, isRetryableValuationError } from "@workspace/api-client-react/valuation-request";

const dropped = () => new TypeError("Network request failed");
const serverError = () => Object.assign(new Error("boom"), { status: 502 });
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const online = () => false;

describe("asking for an item's value", () => {
  it("waits for a slow answer, and sends nothing new while the same details are being asked about", async () => {
    const answer = deferred<number>();
    const send = jest.fn(() => answer.promise);
    const requests = createValuationRequests<number>(online);
    const first = requests.run("a", send);
    const second = requests.run("a", send);
    expect(second).toBe(first);
    expect(send).toHaveBeenCalledTimes(1);
    answer.resolve(600);
    expect(await first).toEqual({ status: "ok", value: 600 });
  });

  it("tries once more by itself after a dropped connection", async () => {
    const send = jest.fn().mockRejectedValueOnce(dropped()).mockResolvedValue(600);
    expect(await createValuationRequests<number>(online).run("a", send)).toEqual({ status: "ok", value: 600 });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("gives up after the second failure, and says whether the phone is offline", async () => {
    for (const offline of [false, true]) {
      const send = jest.fn().mockRejectedValue(serverError());
      const result = await createValuationRequests<number>(async () => offline).run("a", send);
      expect(result).toMatchObject({ status: "failed", retryable: true, offline });
      expect(send).toHaveBeenCalledTimes(2);
    }
  });

  it("does not repeat a refusal or the hourly limit", async () => {
    for (const error of [{ status: 400 }, { status: 403 }, { status: 429, code: "VALUATION_RATE_LIMITED" }]) {
      const send = jest.fn().mockRejectedValue(error);
      expect(await createValuationRequests<number>(online).run("a", send)).toMatchObject({ status: "failed", retryable: false });
      expect(send).toHaveBeenCalledTimes(1);
      expect(isRetryableValuationError(error)).toBe(false);
    }
  });

  it("ignores the old answer once the details have changed", async () => {
    const old = deferred<number>();
    const requests = createValuationRequests<number>(online);
    const first = requests.run("a", () => old.promise);
    const second = requests.run("b", async () => 250);
    expect(await first).toEqual({ status: "superseded" });
    expect(await second).toEqual({ status: "ok", value: 250 });
    old.resolve(600);
  });

  it("asks again on reopening when the app left while waiting, without waiting on the old request", async () => {
    const requests = createValuationRequests<number>(online);
    const first = requests.run("a", () => new Promise<number>(() => {}));
    requests.appHidden();
    expect(requests.appShown()).toBe(true);
    expect(await first).toEqual({ status: "superseded" });
    const send = jest.fn().mockResolvedValue(600);
    expect(await requests.run("a", send)).toEqual({ status: "ok", value: 600 });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("asks again if it failed while the app was away, but not if it was answered, or nothing was waiting", async () => {
    const requests = createValuationRequests<number>(online);
    const failing = requests.run("a", async () => { throw dropped(); });
    requests.appHidden();
    await failing;
    expect(requests.appShown()).toBe(true);

    const answered = requests.run("b", async () => 5);
    requests.appHidden();
    await answered;
    expect(requests.appShown()).toBe(false);

    requests.appHidden();
    expect(requests.appShown()).toBe(false);
  });
});
