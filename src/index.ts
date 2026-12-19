import express, { Request, Response } from "express";

export const app = express();

app.use(express.json());

type Side = "bid" | "ask";

interface Balances {
  [key: string]: number;
}

interface User {
  id: string;
  balances: Balances;
}

interface Order {
  userId: string;
  price: number;
  quantity: number;
}

export const TICKER = "GOOGLE";

const users: User[] = [{
  id: "1",
  balances: {
    "GOOGLE": 10,
    "USD": 50000
  }
}, {
  id: "2",
  balances: {
    "GOOGLE": 10,
    "USD": 50000
  }
}];

// bids sorted descending (highest/best bid at index 0), asks sorted ascending (lowest/best ask at index 0)
const bids: Order[] = [];
const asks: Order[] = [];

function isValidSide(side: unknown): side is Side {
  return side === "bid" || side === "ask";
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

// Place a limit order
app.post("/order", (req: Request, res: Response) => {
  const { side, price, quantity, userId } = req.body ?? {};

  if (!isValidSide(side)) {
    return res.status(400).json({ error: "Invalid side. Expected 'bid' or 'ask'." });
  }
  if (!isPositiveFiniteNumber(price) || !isPositiveFiniteNumber(quantity)) {
    return res.status(400).json({ error: "Price and quantity must be positive finite numbers." });
  }
  if (typeof userId !== "string" || !users.some(u => u.id === userId)) {
    return res.status(400).json({ error: "Invalid or unknown userId." });
  }

  const remainingQty = fillOrders(side, price, quantity, userId);

  if (remainingQty === 0) {
    return res.json({ filledQuantity: quantity });
  }

  if (side === "bid") {
    bids.push({
      userId,
      price,
      quantity: remainingQty
    });
    // Stable sort preserves FIFO time-priority for orders at the same price level
    bids.sort((a, b) => b.price - a.price);
  } else {
    asks.push({
      userId,
      price,
      quantity: remainingQty
    });
    asks.sort((a, b) => a.price - b.price);
  }

  res.json({
    filledQuantity: quantity - remainingQty,
  });
});

app.get("/depth", (_req: Request, res: Response) => {
  const depth: {
    [price: string]: {
      type: Side;
      quantity: number;
    };
  } = {};

  for (const order of bids) {
    if (!depth[order.price]) {
      depth[order.price] = {
        quantity: order.quantity,
        type: "bid"
      };
    } else {
      depth[order.price].quantity += order.quantity;
    }
  }

  for (const order of asks) {
    if (!depth[order.price]) {
      depth[order.price] = {
        quantity: order.quantity,
        type: "ask"
      };
    } else {
      depth[order.price].quantity += order.quantity;
    }
  }

  res.json({
    depth
  });
});

app.get("/balance/:userId", (req: Request, res: Response) => {
  const userId = req.params.userId;
  const user = users.find(x => x.id === userId);
  if (!user) {
    return res.json({
      balances: {
        USD: 0,
        [TICKER]: 0
      }
    });
  }
  res.json({ balances: user.balances });
});

function calculateQuote(side: Side, quantity: number): { quote: number; remainingQuantity: number } {
  const book = side === "bid" ? asks : bids;
  let remainingQuantity = quantity;
  let quote = 0;

  for (const order of book) {
    const fillQty = Math.min(remainingQuantity, order.quantity);
    quote += fillQty * order.price;
    remainingQuantity -= fillQty;
    if (remainingQuantity === 0) {
      break;
    }
  }

  return { quote, remainingQuantity };
}

function handleQuote(req: Request, res: Response) {
  const side = req.body?.side ?? req.query?.side;
  const rawQuantity = req.body?.quantity ?? req.query?.quantity;
  const quantity = typeof rawQuantity === "string" ? Number(rawQuantity) : rawQuantity;

  if (!isValidSide(side)) {
    return res.status(400).json({ error: "Invalid side. Expected 'bid' or 'ask'." });
  }
  if (!isPositiveFiniteNumber(quantity)) {
    return res.status(400).json({ error: "Quantity must be a positive finite number." });
  }

  const { quote, remainingQuantity } = calculateQuote(side, quantity);
  if (remainingQuantity > 0) {
    return res.status(400).json({
      error: "Insufficient liquidity in orderbook",
      availableQuantity: quantity - remainingQuantity,
      requestedQuantity: quantity,
      quote
    });
  }

  return res.json({ quote });
}

app.get("/quote", handleQuote);
app.post("/quote", handleQuote);

function flipBalance(sellerId: string, buyerId: string, quantity: number, price: number) {
  const seller = users.find(x => x.id === sellerId);
  const buyer = users.find(x => x.id === buyerId);
  if (!seller || !buyer) {
    return;
  }
  seller.balances[TICKER] -= quantity;
  buyer.balances[TICKER] += quantity;
  seller.balances["USD"] += quantity * price;
  buyer.balances["USD"] -= quantity * price;
}

function fillOrders(side: Side, price: number, quantity: number, userId: string): number {
  let remainingQuantity = quantity;
  const book = side === "bid" ? asks : bids;
  const canMatch = (restingPrice: number) =>
    side === "bid" ? restingPrice <= price : restingPrice >= price;

  while (book.length > 0 && remainingQuantity > 0) {
    const bestOrder = book[0];
    if (!canMatch(bestOrder.price)) {
      break;
    }

    const fillQty = Math.min(remainingQuantity, bestOrder.quantity);
    const sellerId = side === "bid" ? bestOrder.userId : userId;
    const buyerId = side === "bid" ? userId : bestOrder.userId;

    // Trades always execute at the resting (maker) order's price
    flipBalance(sellerId, buyerId, fillQty, bestOrder.price);

    bestOrder.quantity -= fillQty;
    remainingQuantity -= fillQty;

    if (bestOrder.quantity === 0) {
      book.shift();
    }
  }

  return remainingQuantity;
}

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    console.log(`Trading server listening on port ${PORT}`);
  });
}

