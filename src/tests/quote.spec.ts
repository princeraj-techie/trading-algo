import { app, TICKER } from "../";
import request from "supertest";

describe("Quote endpoint & matching engine bug fixes", () => {
  beforeAll(async () => {
    await request(app).post("/order").send({
      type: "limit",
      side: "bid",
      price: 1400.1,
      quantity: 1,
      userId: "1"
    });

    await request(app).post("/order").send({
      type: "limit",
      side: "ask",
      price: 1400.9,
      quantity: 10,
      userId: "2"
    });

    await request(app).post("/order").send({
      type: "limit",
      side: "ask",
      price: 1501,
      quantity: 5,
      userId: "2"
    });
  });

  it("gets the right quote via POST /quote/ (assignment scenario)", async () => {
    const res = await request(app).post("/quote/").send({
      side: "bid",
      quantity: 2,
      userId: "1"
    });

    expect(res.status).toBe(200);
    expect(res.body.quote).toBe(1400.9 * 2);
  });

  it("gets the right quote via GET /quote query params", async () => {
    const res = await request(app).get("/quote?side=bid&quantity=2");

    expect(res.status).toBe(200);
    expect(res.body.quote).toBe(1400.9 * 2);
  });

  it("walks multiple price levels for a large quote without mutating orderbook", async () => {
    const res = await request(app).post("/quote").send({
      side: "bid",
      quantity: 12,
      userId: "1"
    });

    expect(res.status).toBe(200);
    expect(res.body.quote).toBe(10 * 1400.9 + 2 * 1501);

    const depthRes = await request(app).get("/depth");
    expect(depthRes.body.depth["1400.9"].quantity).toBe(10);
    expect(depthRes.body.depth["1501"].quantity).toBe(5);
  });

  it("calculates ask quotes from highest bid down", async () => {
    await request(app).post("/order").send({
      type: "limit",
      side: "bid",
      price: 1400.5,
      quantity: 2,
      userId: "1"
    });

    const res = await request(app).post("/quote").send({
      side: "ask",
      quantity: 3,
      userId: "2"
    });

    expect(res.status).toBe(200);
    expect(res.body.quote).toBe(2 * 1400.5 + 1 * 1400.1);
  });

  it("returns 400 when quote liquidity is insufficient", async () => {
    const res = await request(app).post("/quote").send({
      side: "bid",
      quantity: 100,
      userId: "1"
    });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Insufficient liquidity/i);
    expect(res.body.availableQuantity).toBe(15);
  });

  it("executes incoming asks at the resting bid (maker) price", async () => {
    const u1Before = await request(app).get("/balance/1");
    const u2Before = await request(app).get("/balance/2");

    // Resting bids right now: 2 @ 1400.5 (user 1) and 1 @ 1400.1 (user 1)
    // User 2 places an ask at 1390 for qty 2 -> should fill at 1400.5 (maker price), NOT 1390!
    const orderRes = await request(app).post("/order").send({
      type: "limit",
      side: "ask",
      price: 1390,
      quantity: 2,
      userId: "2"
    });

    expect(orderRes.status).toBe(200);
    expect(orderRes.body.filledQuantity).toBe(2);

    const u1After = await request(app).get("/balance/1");
    const u2After = await request(app).get("/balance/2");

    expect(u1After.body.balances[TICKER]).toBe(u1Before.body.balances[TICKER] + 2);
    expect(u1After.body.balances["USD"]).toBe(u1Before.body.balances["USD"] - 2 * 1400.5);
    expect(u2After.body.balances[TICKER]).toBe(u2Before.body.balances[TICKER] - 2);
    expect(u2After.body.balances["USD"]).toBe(u2Before.body.balances["USD"] + 2 * 1400.5);
  });

  it("validates order inputs and handles unknown users consistently", async () => {
    const badSide = await request(app).post("/order").send({
      side: "hold",
      price: 100,
      quantity: 1,
      userId: "1"
    });
    expect(badSide.status).toBe(400);

    const badQty = await request(app).post("/order").send({
      side: "bid",
      price: 100,
      quantity: -5,
      userId: "1"
    });
    expect(badQty.status).toBe(400);

    const badUser = await request(app).post("/order").send({
      side: "bid",
      price: 100,
      quantity: 1,
      userId: "999"
    });
    expect(badUser.status).toBe(400);

    const missingBalance = await request(app).get("/balance/999");
    expect(missingBalance.status).toBe(200);
    expect(missingBalance.body).toEqual({
      balances: {
        USD: 0,
        [TICKER]: 0
      }
    });
  });

  it("respects FIFO time priority at the same price level", async () => {
    // Clear remaining 1400.1 bid first so book only has asks
    await request(app).post("/order").send({
      type: "limit",
      side: "ask",
      price: 1400.1,
      quantity: 1,
      userId: "2"
    });

    const u1Before = await request(app).get("/balance/1");
    const u2Before = await request(app).get("/balance/2");

    // Both user 1 and user 2 place bids at exact same price 1300; user 1 is first (FIFO)
    await request(app).post("/order").send({
      type: "limit",
      side: "bid",
      price: 1300,
      quantity: 1,
      userId: "1"
    });
    await request(app).post("/order").send({
      type: "limit",
      side: "bid",
      price: 1300,
      quantity: 1,
      userId: "2"
    });

    // User 2 sells 1 at 1300 -> must match User 1's older bid, NOT User 2's newer bid
    await request(app).post("/order").send({
      type: "limit",
      side: "ask",
      price: 1300,
      quantity: 1,
      userId: "2"
    });

    const u1After = await request(app).get("/balance/1");
    const u2After = await request(app).get("/balance/2");

    expect(u1After.body.balances[TICKER]).toBe(u1Before.body.balances[TICKER] + 1);
    expect(u2After.body.balances[TICKER]).toBe(u2Before.body.balances[TICKER] - 1);
  });
});
