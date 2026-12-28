# Five-minute owner walkthrough

You will run a two-burger ticket from the POS to the pass and watch the stock move. Everything
is synthetic and stays on your Mac.

## Before you start (one minute)

```bash
./scripts/demo
```

This starts the local stack, loads Harbor Street Grill, builds the app and opens it on two
simulators: **RELAY iPad**, which will be the pass, and **RELAY iPhone**, the grill and assembly line.
The first time takes several minutes and about 5 GB of disk space.

The iPad shows "Development · synthetic data" at the top and the iPhone "Dev". That label is always there in this build.

## 1. Sign in as the owner (iPad)

- Email `owner@harbor.example.test`, password `relay-demo-2026`.
- You land on **Today**. Open **Inventory**. Ground beef shows on hand 5.000 kg, reserved 0,
  available 5.000 kg. Burger buns show 10, 0, 10.

## 2. Pair the iPhone as a kitchen device

- iPad: **Setup → Team and devices → Add a kitchen screen**. Tap **More than one station**,
  switch on Grill and Assembly, tap **Create code**. The code appears once. For a single
  station, one tap on its name makes the code.
- iPhone: on the sign-in screen tap **I have a code** and enter it.
- iPhone now lists the staff who may use it. Tap **Gary Grill**, PIN `4827`. The board is empty.

## 3. Send a held ticket

```bash
./scripts/demo-order
```

Ticket 0042, two burgers, held at the POS. The command prints the order id (`ord_…`).

- iPad, **Kitchen**: ticket 0042 appears on its own, marked **Held**. Nothing to cook yet.
- **Inventory**: unchanged. A held ticket reserves nothing.

## 4. Release it

```bash
./scripts/demo-order release <the ord_… id>
```

- iPhone: ticket 0042 appears for Gary without a refresh, as one row: **2 Burger** with one
  **Start**. Identical items are one row with their count. The line **To make** at the top
  adds the same item up across every open ticket; it is for reading and marks nothing done.
- iPad, **Inventory**: beef 5.000 on hand, 0.300 reserved, 4.700 available. Buns 10, 2, 8.

## 5. Cook

- iPhone, Gary: tap the row to open it, then **Start** on portion 1. (One tap on the row's own
  **Start** starts both; opening the row is for doing one at a time.) Beef becomes 4.850 on
  hand, 0.150 reserved. The available figure stays 4.700: cooking turns a reservation into
  consumption, it does not take more.
- Tap **Start** on the other burger. Beef 4.700, reserved 0, available 4.700. Buns 8, 0, 8.
- Tap **Ready**. Both burgers are one row again, and one tap marks both.
- iPad, **Kitchen**: ticket 0042 says **Being made**, its burgers say **Assembly**, and **Hand
  off** is disabled. One station being done is not the order being done.
- iPhone: tap **Lock**, then unlock as **Ana Assembly**, PIN `5913`. Start and Ready both
  portions. Stock does not move: each burger was already consumed once.

## 6. Hand off

- iPad, **Kitchen**: ticket 0042 now says **Ready to hand off** and has moved to the top. Tap
  **Hand off**.
- The ticket leaves the line device. On the iPad it stays in its place for 30 seconds, marked
  **Handed off**, with **Undo**. Then it leaves the live list. Tap **Show handed off (1)** under the
  list to see it again, marked **Handed off** with the time and your name.

## 7. Trace the stock

- iPad, **Inventory → Ground beef**. The movement list shows two consumptions of 0.150 kg.
- Tap one. It names the ticket, the portion, who started it and when. Tap through to the order
  to see its whole timeline, including the handoff.

## What you just saw

| Moment | Beef on hand / reserved / available |
| --- | --- |
| Held | 5.000 / 0 / 5.000 |
| Released | 5.000 / 0.300 / 4.700 |
| First burger started | 4.850 / 0.150 / 4.700 |
| Second burger started | 4.700 / 0 / 4.700 |
| Handed off | 4.700 / 0 / 4.700 |

## If you have two more minutes

- **A dropped burger.** On the line device, after **Start**: tap the row, **Report a mistake**,
  **Dropped**. One tap. The dropped burger stays used and is recorded as waste; a remake appears
  on the ticket and uses stock when it is started. Two burgers and one remake use three
  portions, never four.
- **Spanish.** In the simulator: **Settings → General → Language & Region**, add Spanish and
  put it first. The whole app reads in Spanish, and so do the server's own sentences. Names, notes and
  reasons stay as somebody typed them. Nobody who works in Spanish has read it yet.
- **A replacement.** iPad, **Kitchen**, **Show handed off (1)**, ticket 0042: **Open
  replacement**, one burger, pick or type a reason, **Send to kitchen**.
  A second run opens; the first handoff stays in the history. Cook and hand it off: beef ends at
  4.550.
- **A change mid-cook.** **Setup → More → Simulated POS**, open a ticket, change a quantity after
  cooking has started. The pass shows a decision to make instead of changing the ticket
  silently.
- **A count.** **Inventory → an ingredient → Count**. Enter what is on the shelf; on hand
  becomes that number and the difference is kept in the history.
  If a ticket or a delivery moves that stock while you count, Relay asks one question when you
  save: did you count before or after it?
- **The day so far.** **Today** starts with what needs you, each thing with its next step. Under
  it are the orders, average time, late orders, and remakes and waste. Tap a number to see the
  list behind it, or the arrows beside the date for an earlier day. The target time that makes
  an order late is under **Setup → Restaurant**.
- **A new restaurant, from nothing.** Sign out, **Set up a restaurant**. The checklist has four
  steps: connect the POS, set up your stations (Grill, Fryer, Prep and Pickup are one tap each,
  then send each menu category to its stations), add your screens and cooks (one tap on a
  station makes a screen's code), and send a test ticket. Stock comes after that and can wait:
  write a recipe for a best seller (an ingredient that is not in the list is created right
  there), then type what is on the shelf. **Setup → Menu** shows how many dishes track stock.
- **A lost connection.** `./scripts/dev-down` while the app is open. A banner says
  **Reconnecting** and gives the time the screen was last updated. `./scripts/dev-up` and it
  catches up.

## Stop

```bash
./scripts/dev-down
```

Start over with fresh data:

```bash
./scripts/reset-dev --yes-delete-synthetic-dev-data
```
