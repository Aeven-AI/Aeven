/**
 * Loaded before a Host whose clock is wrong, as a computer's is when its time was set by hand: every time the Host
 * asks for is `AVN_TEST_CLOCK_MS` milliseconds off. File times come from the operating system and stay right.
 */
const off = Number(process.env.AVN_TEST_CLOCK_MS ?? 0)
const RealDate = Date
const realNow = RealDate.now.bind(RealDate)
RealDate.now = () => realNow() + off
const ShiftedDate = new Proxy(RealDate, {
  apply: () => new RealDate(RealDate.now()).toString(),
  construct: (target, args, newTarget) =>
    Reflect.construct(target, args.length === 0 ? [RealDate.now()] : args, newTarget === ShiftedDate ? target : newTarget),
})
globalThis.Date = ShiftedDate
