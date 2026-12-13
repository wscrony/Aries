# ARIES · 2D Recovery Simulator

**Developed by Wook-Shin Han & Codex**

Explore how a database recovers from a crash. Follow a log record from memory to disk, open a checkpoint and compare the changes that survive with those that get rolled back.

![The ARIES simulator showing memory, disk and the transaction schedule](simulator.png)

Open [index.html](index.html) directly in a browser. The [2D simulator](simulator.png) works offline with standard HTML controls.

## Run with Streamlit

From the project directory, run the following with Python 3.12.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m streamlit run streamlit_app.py
```

For [Streamlit Community Cloud](https://docs.streamlit.io/deploy/streamlit-community-cloud/deploy-your-app/deploy), select GitHub repository `wscrony/Aries`, branch `main` and entrypoint `streamlit_app.py`. The suggested subdomain is `aries`, subject to availability. The app loads the bundled `index.html` and runs the simulation in the browser. No secrets or external database are required. Rebuild and commit `index.html` when changing the simulator source.

## Follow an animated step

Select **Play** or advance with the arrow keys. Each step has two or three numbered captions. Match their numbers to the highlighted rows. Moving labels show values, log positions or pointers passing between structures. The numbers stay visible after the animation finishes. Press **R** or **Replay step** to repeat just that step. Space pauses and resumes playback, including the current animation. Choose **0.5×** for a slower demonstration. The operating system's reduced motion setting keeps the numbered explanation and skips movement.

- **Crash** clears the volatile rows and identifies the lost log records.
- **Analysis** checks the master record, reads the surviving WAL and rebuilds the two recovery tables.
- **Redo** compares pageLSN with the candidate LSN. A replay shows the old value changing into the recovered value. A skip leaves the value alone.
- **Undo** follows the transaction chain and records each reversal in a new CLR.

## Follow the default checkpoint

**Basic recovery** opens just before the crash. The master record points to **LSN 30**, the beginning of the last published checkpoint. The checkpoint tables are at **LSN 50**. The end of the durable WAL is **flushedLSN 60**.

Select **LSN 50 · END_CKPT** in the WAL file. Its **TT · 2** and **DPT · 3** badges count entries in the two snapshots inside this record. The master record holds just the pointer to BEGIN_CKPT. Choose a saved entry to compare it with memory. For example, the saved T2 lastLSN is 40 while the live T2 lastLSN is 80. B was dirty when the snapshot was taken, then written to disk before the crash.

![The transaction table and dirty page table inside END_CKPT at LSN 50](checkpoint-tables.png)

Select **Play** to rewind and watch all the writes, the crash and recovery. **Watch writes** pauses just before the crash. Choose **Master record → Watch checkpoint** for a shorter replay that pauses as the pointer changes. You can also [watch the recorded walkthrough](checkpoint-walkthrough.mp4).

| LSN | What happens |
| --- | --- |
| 10, 20 | T1 writes A and T2 writes B. Both pages are dirty. |
| 30 | BEGIN_CKPT starts a fuzzy checkpoint. Transactions can keep working. |
| 40 | T2 updates C to 340 while the checkpoint is in progress. |
| 50 | END_CKPT captures T1 and T2 and the dirty pages A, B and C. Once the WAL is durable through 50, the simulator sets the master record to 30. The buffer manager then writes B to disk. |
| 60 | T1’s commit reaches the WAL. |
| 70, 80 | T2 updates C again and requests a commit. Both records are still buffered when the crash occurs. |

**Analysis** follows the master record to 30 and scans forward. At 50, it merges the saved tables with what it has seen. **Redo** starts at 10 because A’s earliest possibly missing update predates the checkpoint. To see the difference, crash immediately after saving END but before updating the master record. Analysis then starts at the first saved record because no earlier checkpoint has been published.

**C. Mohan** is the [main inventor of ARIES](https://www.sigmod.org/publications/dblp/db/conf/vldb/award1999.html). Select his portrait in the header for a larger view and a link to the [1992 ARIES paper at IBM Research](https://research.ibm.com/publications/aries-a-transaction-recovery-method-supporting-fine-granularity-locking-and-partial-rollbacks-using-write-ahead-logging). The build embeds the supplied portrait from `sim/assets/c-mohan.png` so the photo works offline.

## Compare memory and disk

The teal **Memory** area contains the volatile log buffer, cached pages, transaction table, dirty page table, flushedLSN and ToUndo. The blue **Disk** area contains the durable write-ahead log (WAL), all six data pages and the master record. The clickable checkpoint entries in the disk header are shortcuts into the WAL.

The two log tables share the same columns. Read the log sequence number (LSN), transaction, operation, page, change and previous LSN from left to right. Hover over a row or focus it with Tab to highlight related entries. Select a record to inspect its links. The **WAL file** title and expand icon open [both full logs](log-comparison.png), including records generated after restart. For END_CKPT, the two table badges replace the usual page, change and prevLSN fields.

Phones show both log tables first. Tap **Explain** above the playback controls for the current step.

## Start with one question

Will a commit survive if its log record is still in memory?

In **Basic recovery**, T1's COMMIT is safe at LSN 60. Its page A still holds 100 on disk and 150 in memory. T2's update to B already reached disk. The WAL file also holds T2's first update to C at LSN 40, from 300 to 340. The log buffer holds two more records, T2's second update to C from 340 to 370 at LSN 70 and its COMMIT request at LSN 80.

Try both paths from the opening screen. Use the circular restart arrow between runs.

| Actions | A | B | C | Why |
| --- | --- | --- | --- | --- |
| **Crash now** → **Result** | 150 | 200 | 300 | The crash discards both buffered records. Recovery rolls back T2. |
| **Flush log** → **Crash now** → **Result** | 150 | 260 | 370 | The flush advances flushedLSN from 60 to 80. Both commits survive. |

**Flush log** writes the pending log records in order. The data pages on disk stay unchanged until a separate page write. Select **Watch writes** to see the log buffer fill, or press **Play** from the opening screen to follow the first path.

1. **Analysis** reads the durable log to reconstruct the transaction table and the dirty page table. A dirty page may have changes missing from disk.
2. **Redo** repeats history. A needs its update. B already has its update, so Redo skips it. C needs the change from 300 to 340, even though T2's commit request was lost.
3. **Undo** reverses T2's changes in reverse order. C returns to 300, then B returns to 200. A stays at 150. Each reversal creates a compensation log record (CLR) so another crash can be handled safely.

The **Result** phase first shows the recovered database. A separate final step illustrates the buffer manager writing repaired pages to disk.

## Read the transaction schedule

Read **Transaction schedule** from top to bottom. Each transaction has its own column. Select a row to pause at that operation and compare memory with disk. The LSN column has a green dot for a durable record, an amber dot for a buffered record and a crossed-out number for a lost record.

Select the **Transaction schedule** heading or press **S** for the [full schedule](transaction-schedule.png). Each row shows one operation in time order with its transaction, log position and current status. Reads create no log record. After a crash, **Lost** marks records that were still buffered. The simulator retains this replay for learning. ARIES recovers using the surviving WAL, master record and data pages. The checkpoint boundaries span all transaction columns. The schedule omits cleanup records and recovery steps.

## Try replacing a cached page

The disk keeps all six pages A through F. The buffer pool can hold three cached copies. Page letters identify pages. The three memory frames can each hold any page. The frame number is shown in the page inspector.

1. On the first **Basic recovery** screen, choose D on disk and select **Read page D**. A is the least recently used page. Its cached value of 150 is newer than its disk value of 100. The write-ahead log already protects this change, so the simulator writes A to disk first.
2. D takes over frame 1. The disk still has all six pages, including A and D. Choose **Crash now**, then **Redo**. Redo can skip A at LSN 10 because its disk copy is now current.
3. For a different outcome, restart the scenario and read A first. This is a buffer hit. Reading D next replaces the clean copy of B without a disk write.

In [Buffer replacement](index.html#buffer), choose **Watch writes** to start with empty memory and read B, D, E and F. B leaves memory when F arrives. A read does not generate an update log record. This simulator uses least recently used (LRU) replacement for unpinned frames.

Mint badges on disk indicate pages with a cached copy. Gray badges indicate disk-only pages. The Cache column shows which frame holds each copy. In memory an amber dot identifies a dirty copy, and a mint dot marks a clean one.

## Follow the recovery tables

Select a transaction or a dirty page entry to see its lastLSN or recLSN and open the corresponding record. The log follows the current operation. Use the arrows to browse a long log. During Undo, select a ToUndo number to find its transaction and position in the queue.

Try [Checkpoint](index.html#checkpoint) for a second example with three transactions. It points to BEGIN_CKPT at 60. T2 then changes C at 70. END_CKPT at 80 saves both tables. The buttons next to END_CKPT in the disk header show entries saved in this log record. Select the saved T2 entry to compare its lastLSN of 70 with the live value of 100. Use **Watch writes** to see the pointer change only after the checkpoint is durable.

## Explore

| Control | What it does |
| --- | --- |
| Space, Play or Pause | Start, pause or resume playback |
| Replay step or R | Repeat the current explanation without advancing |
| END_CKPT | Inspect the transaction table and dirty page table saved in this log record |
| Master record → Watch checkpoint | Follow the creation and publication of the checkpoint |
| Left or Right arrow | Move one operation backward or forward |
| Home, End, timeline or phase name | Jump to a different point |
| Select a page or log entry | Compare page versions, follow log links or jump to a related step |
| WAL file | Expand both logs and inspect any record |
| Bracket keys [ and ] | Move backward and forward through the log |
| Transaction schedule or S | Review the interleaved transactions and jump to an operation |
| Flush log | Make pending records durable at the pre-crash snapshot |
| Inspect data | Open the complete log and tables with keyboard-accessible entries |
| Experiment | Choose the last durable record and the version of each page saved to disk |
| Crash now | Lose volatile state at the selected point before recovery |
| Crash again | Restart recovery with only the log and disk visible at the current step |
| Original run | Return to the exact step where you triggered the extra crash |
| Guide or ? | Review terms, recovery rules and controls |

Try **Experiment** in Basic recovery. Set the crash point to LSN 20 and leave B on disk at 260. T1 has no COMMIT yet, so A also goes back to its original value.

In **Checkpoint**, Analysis begins at LSN 60. Redo starts at LSN 20 because the checkpoint lists an older change to A that may still be missing.

In **Interrupted rollback**, follow T2's CLR at LSN 70. Redo can repeat that reversal. Undo follows its undoNextLSN to 20, skipping the change already reversed. To try this yourself in Basic recovery, select **Crash again** right after the first CLR appears during Undo.

## Model and source

Each of the six preallocated pages holds one integer. The examples use exclusive writes. During normal execution, the log buffer holds up to three records. A flush saves a batch in order. A dirty page eviction forces the log through that page's pageLSN before the write. A crash discards any records still buffered. Recovery records start at LSN 200 to keep them distinct from discarded entries in the replay. During recovery the simulator flushes each new record within the same step. One update occurs between the two checkpoint records. For these examples both tables are captured at END_CKPT. In a fuzzy checkpoint the snapshot can reflect a point between BEGIN_CKPT and END_CKPT. The model leaves out page allocation, physical byte offsets, lock management and background writes during recovery. Flushing all repaired pages is optional after ARIES recovery.

For further reading, see [UC Berkeley CS 186, Recovery](https://cs186berkeley.net/notes/note14/).

Run `npm ci`, `npm test` and `npm run build` from this directory to install dependencies, run the tests and rebuild the standalone simulator. The build embeds the licenses for Space Grotesk and IBM Plex Mono.

- `sim/engine.js` generates the log, normal execution, recovery snapshots and restart branches.
- `sim/steps.js` derives the numbered explanations from the previous and current snapshots.
- `sim/motion.js` animates the linked records and page values independently of recovery state.
- `test/steps.test.js` checks the explanations across scenarios, restarts, checkpoint publication and partial log flushes.
- `sim/board.js` renders the linked memory, disk and schedule tables and the expanded log view.
- `test/board.test.js` checks log placement, checkpoint and restart visibility, and the records discarded at each crash.
- `sim/index.html`, `sim/ui.js` and `sim/ui.css` provide the interface and explanations.
- `test/simulator.test.js` checks all 224 supported combinations of crash point, buffered records and disk versions, schedule order, log flushes, cache hits, clean and dirty evictions, disk coverage for every resident page, and second crashes during each default recovery.
