# ARIES · 2D Recovery Simulator

This simulator brings to life the ARIES recovery algorithm pioneered by [C. Mohan](https://en.wikipedia.org/wiki/C._Mohan).

Open **Basic recovery** and select **See merge →** beside the transaction table. The log says T2 updated C at LSN 40. The checkpoint still has T2 at 20 and no entry for C. Which values should survive restart analysis?

[Watch T2 link its updates](write-40.mp4) · [See the merge](checkpoint-merge.png) · [Watch the walkthrough](checkpoint-walkthrough.mp4) · [Read Figure 10 in Mohan et al. (1992), p. 124](https://www.cs.cmu.edu/~15849g/readings/mohan92.pdf#page=31)

![The ARIES simulator showing memory, disk and the transaction schedule](simulator.png)

Open [index.html](index.html) directly in a browser. The [2D simulator](simulator.png) works offline with standard HTML controls.

## Run with Streamlit

From the project directory, run the following with Python 3.12.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m streamlit run streamlit_app.py
```

For [Streamlit Community Cloud](https://docs.streamlit.io/deploy/streamlit-community-cloud/deploy-your-app/deploy), select GitHub repository `wscrony/Aries`, branch `main` and entrypoint `streamlit_app.py`. Choose an available subdomain under **App URL**. The app loads the bundled `index.html` and runs the simulation in the browser. No secrets or external database are required. Rebuild and commit `index.html` when changing the simulator source.

## Follow an animated step

Select **Play** or advance with the arrow keys. Each step has two or three numbered captions. Match their numbers to the highlighted rows. Moving labels show values, log positions or pointers passing between structures. The numbers stay visible after the animation finishes. Press **R** or **Replay step** to repeat just that step. Space pauses and resumes playback, including the current animation. Choose **0.5×** for a slower demonstration. The operating system's reduced motion setting keeps the numbered explanation and skips movement.

A large [phase title](phase-analysis.png) introduces each stage before its first animation. Analysis, Redo and Undo show their position in the three recovery passes. The title uses the same playback clock as the animation. Pause, change speed or step forward at any time.

- **Crash** clears the volatile rows and identifies the lost log records.
- **Analysis** checks the master record, reads the surviving WAL and rebuilds the two recovery tables.
- **Redo** compares pageLSN with the candidate LSN. A replay shows the old value changing into the recovered value. A skip leaves the value alone.
- **Undo** follows the transaction chain and records each reversal in a new CLR.

## Which write happens first?

Choose **Watch LSN 40** in Basic recovery, or select **Write C = 340** in the schedule and step through it. On a phone, open **Explain** to see the shortcut. The [animation](write-40.mp4) follows the record-locking example in [Mohan et al., §5.1, p. 115](https://cs.uwaterloo.ca/~david/cs448/aries-mohan.pdf#page=22).

| One write in memory | C | C pageLSN | Log buffer | T2 lastLSN |
| --- | --- | --- | --- | --- |
| [1 · Edit C](edit-page.png) | 300 → 340 | 0 | Empty | 20 |
| [2 · Copy prevLSN](copy-prevlsn.png) | 340 | 0 | UPDATE 40, prevLSN 20 | 20 |
| [3 · Set LSNs](advance-lastlsn.png) | 340 | 40 | UPDATE 40, prevLSN 20 | 40 |

T2 pins C and takes an exclusive page latch. Pinning prevents replacement. Holding the latch through the log append keeps edits and log records in the same order for this page. After setting pageLSN and the transaction pointers, T2 releases the latch and unpins C. The simulator shows the protected interval in slow motion. Other transactions cannot observe the intermediate page state.

**Why does recLSN already say 40?** The buffer manager records the next available LSN when fixing a clean page for a write ([§4.4, p. 114](https://cs.uwaterloo.ca/~david/cs448/aries-mohan.pdf#page=21)). In this example no other log append intervenes. Record 40 appears in the next step. The checkpoint’s earlier copy still lists T2 at 20.

**Write-ahead logging governs disk writes.** The [WAL rule](https://cs.uwaterloo.ca/~david/cs448/aries-mohan.pdf#page=4) requires the log through 40 to be durable before the updated C can reach disk. At all three steps flushedLSN is 30 and the disk copy of C is 300. Crash in step 1 and the unlogged edit disappears. Crash in step 2 or 3 and the buffered log record disappears too. Once 40 reaches disk, [Analysis can follow its prevLSN](lsn-40.mp4) and Redo can reconstruct the change.

## Why the default checkpoint needs a merge

**Basic recovery** opens just before the crash. The master record points to **LSN 30**, the beginning of the last published checkpoint. The checkpoint tables are at **LSN 50**. The end of the durable WAL is **flushedLSN 60**.

Choose **Watch writes** to see how the snapshot falls behind. **Master record → Watch checkpoint** jumps to the checkpoint and pauses when its pointer changes. **Play** from the opening screen runs the entire example.

| LSN | What happens |
| --- | --- |
| 10, 20 | T1 writes A and T2 writes B. Both pages become dirty. |
| 30 | BEGIN_CKPT opens the checkpoint. The simulator copies the transaction table (TT) and dirty page table (DPT) before the next update. |
| 40 | T2 changes C from 300 to 340. The live tables advance while the copies stay frozen. |
| 50 | END_CKPT contains those earlier copies. After the log is durable through 50, the master record points to 30. The buffer manager then saves B to disk. |
| 60 | T1 commits. Its END record reaches disk. |
| 70, 80 | T2 updates C again and requests a commit. Both records are still buffered at the crash. |

Select **END_CKPT at 50** in the WAL to inspect its two TT entries and two DPT entries. Select any saved row to compare it with the live tables. T2 has lastLSN 20 in the snapshot, 80 in memory just before the crash and 40 in the surviving update log.

![Saved checkpoint rows including both transaction pointers](checkpoint-tables.png)

### Restart analysis, Figure 10

Select **Analysis** in Basic recovery. Analysis starts with empty tables, reads the master record and opens the log at BEGIN_CKPT 30. Press **→** three times to [watch the three steps at LSN 40](lsn-40.mp4). You can also select the numbered actions below the explanation or open the WAL row for LSN 40 and choose a step.

**How can a scan starting at 30 know about 20?** Before the crash, T2 wrote B at 20. The system checkpoint at 30 left T2’s lastLSN at 20. When T2 wrote C at 40, it copied that old lastLSN into record 40’s prevLSN field. Analysis reads the number directly from record 40. It can initialize the pointer without scanning back to 20 or reading the checkpoint tables at 50.

| Step at LSN 40 | Field read in record 40 | T2 lastLSN | T2 UndoNxtLSN | DPT |
| --- | --- | --- | --- | --- |
| [1 · Register T2](analysis-register.png) | prevLSN = 20 | 40 | **20** (initial value) | Empty |
| [2 · Update T2](analysis-update.png) | An undoable UPDATE at LSN 40 | 40 | **40** | Empty |
| [3 · Add C to DPT](analysis-dirty.png) | A redoable update to C at LSN 40 | 40 | 40 | **C · 40** |

All three steps use one WAL record. The stored prevLSN stays at 20. Analysis updates the in-memory UndoNxtLSN to 40 because undoing T2 must start with its change to C. It skips the insertion step for a transaction or dirty page already in the corresponding table.

### Merge at END_CKPT 50

At 50, Analysis merges the saved rows into the scan. **See merge →** jumps to this step. Select a row to see why its value wins.

| Entry | Scan before 50 | Saved at 50 | Result |
| --- | --- | --- | --- |
| T1 · lastLSN / UndoNxtLSN | — | 10 / 10 | Insert 10 / 10 |
| T2 · lastLSN / UndoNxtLSN | 40 / 40 | 20 / 20 | Keep 40 / 40 |
| A · recLSN | — | 10 | Insert 10 |
| B · recLSN | — | 20 | Insert 20 |
| C · recLSN | 40 | — | Keep 40 |

![Scanned entries, saved entries and the actual merge result](checkpoint-merge.png)

Replacing both tables with the snapshot would omit C from Redo and start T2’s Undo at 20, skipping 40. Using only the scan would miss A’s committed update. At 60, T1’s END removes it from the TT. A stays in the DPT, so Redo starts at 10. Try crashing just after END_CKPT reaches disk and before the master record changes. With no published checkpoint yet, this example scans from the first log record.

The rules differ by table. An existing transaction keeps its entire scanned row. A saved page supplies its recLSN even if the scan already has that page. Entries found only by the scan survive. Select [Dirty twice](index.html#twice) and **See merge →** for [the page case](dirty-twice.png). A write at 20, a page flush, then another write at 30 leave the scan at 20 and the checkpoint at 30. The merged recLSN is 30, so Redo begins at 30.

### When does Analysis remove T1?

[Watch Analysis read END 60 and then remove T1](lsn-60.mp4). In **Basic recovery**, select **See merge →**, then advance twice.

1. **Read END** highlights WAL record 60 and looks up T1. Its row still has lastLSN 10 and UndoNxtLSN 10.
2. **Remove T1** follows [Figure 10, page 124](https://people.csail.mit.edu/tdanford/6830papers/mohan-aries.pdf#page=31). T2 stays at 40. A, B and C stay in the dirty page table. T1 committed, but A’s update might still be missing on disk.

If a second crash leaves a completed rollback without its END, Analysis writes the missing record before deleting the row. Redo scans through that new END and skips it without reading a page.

### Redo and the recLSN lower bound

[Watch the Redo and Undo comparisons](compare-lsns.mp4) or choose **Basic recovery → Redo**. The panel visits the dirty page table in the order Analysis added its entries. C starts the minimum at 40, A lowers it to 10, and B at 20 leaves it unchanged. The master record points Analysis to 30, but Redo needs to go back to **10** to recover A.

![The running minimum moves from 40 to 10, then stays at 10](redo-start.png)

[Watch four Redo checks](redo-pace.mp4) from the **Checkpoint** scenario. At 1× speed, the Redo test reveals one condition every 2 seconds on the first page check, then every 1.5 seconds, 1.05 seconds and finally 0.675 seconds from the fourth check on. Compare the values before each **Yes** or **No** appears. Fetching a page and deciding whether to replay the same record count as one check. **Replay step** preserves the pace. A new recovery starts slowly again.

Follow the highlighted number along the WAL. Select any number to inspect the record. Checkpoint and transaction markers have no page to replay. For a page update or CLR, Redo checks the DPT entry and the record's LSN against recLSN before looking at pageLSN. In **Checkpoint**, record 30 is below C’s recLSN of 70, so the panel shows **No page read**.

In **Basic recovery**, Redo finds page B at pageLSN 20 when it examines record 20. It leaves B at 260 and raises the DPT entry from 20 to **21**. The [Figure 11 rule](https://cs.uwaterloo.ca/~david/cs448/aries-mohan.pdf#page=32) sets recLSN to pageLSN + 1. A bound can fall between log records. Select B in the dirty page table to open the disk version’s log record at 20.

In **Interrupted rollback**, A is already at 40 when Redo examines 10. Raising recLSN to 41 lets Redo skip record 40 without another page check. For C, the bound rises from 50 to 51. CLR 70 still passes that test and restores C to 300. If Undo later changes a clean page, its new CLR starts a fresh dirty interval.

![Record 20 passes the DPT checks but fails the pageLSN test, so Redo keeps B at 260](redo-test.png)

### Follow UndoNxtLSN

Select **Interrupted rollback → Undo**. T2's latest record is CLR 70, but its next undo pointer is 20. The panel compares T2's 20 with T3's 40 and selects the larger pointer. After T3 finishes, only T2's 20 remains. Use **Replay step** to repeat the comparison or **S** to see the full transaction schedule.

![The next undo is the larger of the two UndoNxtLSN values](undo-maximum.png)

The transaction table shows the transaction’s state, lastLSN and UndoNxtLSN. Select a transaction to follow either pointer. U means unprepared. P means prepared and awaiting a decision. The schedule calls the commit operation **Commit**. Its log record is **END · commit**. An END removes the transaction. Analysis writes a missing END only for a U transaction whose UndoNxtLSN is zero.

### Where do the two CLR pointers come from?

[Watch T2 write both CLRs](undo-clr.mp4) or choose **Basic recovery → Undo** and advance three steps. The numbered controls let you revisit each copy. Select a field in the right-hand panel to inspect its source or destination.

1. **[prevLSN](clr-prev.png)** links the new record to T2's previous log record. Copy T2’s current lastLSN (40) from the transaction table.
2. **[UndoNxtLSN](clr-next.png)** tells Undo where to resume. Read prevLSN (20) from UPDATE 40, the record being undone.
3. **[Update TT](undo-pointer.png)** restores C to 300 and appends CLR 200. Following [Figure 12, page 127](https://people.csail.mit.edu/tdanford/6830papers/mohan-aries.pdf#page=34), the page and T2's lastLSN take the new log number 200. UPDATE 40's prevLSN supplies 20 to T2's UndoNxtLSN. CLR 200 stores the same pointer for a subsequent restart.

| UPDATE being undone | New CLR | prevLSN from T2.lastLSN | UndoNxtLSN from UPDATE.prevLSN | T2 after append (lastLSN, UndoNxtLSN) |
| --- | --- | --- | --- | --- |
| 40 · C | 200 | 40 | 20 | (200, 20) |
| 20 · B | 210 | 200 | 0 | (210, 0) |

The [second CLR](clr-210.png) makes the distinction clear. T2 last wrote CLR 200, yet it is undoing UPDATE 20. UPDATE 20 has no predecessor, so the simulator displays a zero as the end of the chain. END 220 then removes T2.

Try **Crash again** during either draft step. The draft has no durable record, so recovery still has to undo that UPDATE. After CLR 200 reaches the WAL, Analysis recovers the pointer to 20. After CLR 210, a crash before END leaves only the missing END to write for T2.

![T2 after the first CLR showing lastLSN 200 and UndoNxtLSN 20](undo-pointer.png)

**[C. Mohan](https://en.wikipedia.org/wiki/C._Mohan)** is the [main inventor of ARIES](https://www.sigmod.org/publications/dblp/db/conf/vldb/award1999.html). Select his portrait in the header for a larger view and a link to the [1992 ARIES paper at IBM Research](https://research.ibm.com/publications/aries-a-transaction-recovery-method-supporting-fine-granularity-locking-and-partial-rollbacks-using-write-ahead-logging). The build embeds the supplied portrait from `sim/assets/c-mohan.png` so the photo works offline.

## Compare memory and disk

The teal **Memory** area contains the volatile log buffer, cached pages, transaction table, dirty page table, flushedLSN and ToUndo. The blue **Disk** area contains the durable write-ahead log (WAL), all six data pages and the master record. The clickable checkpoint entries in the disk header are shortcuts into the WAL.

The two log tables share the same columns. Read the log sequence number (LSN), transaction, operation, page, change and previous LSN from left to right. Hover over a row or focus it with Tab to highlight related entries. Select a record to inspect its links. The **WAL file** title and expand icon open [both full logs](log-comparison.png), including records generated after restart. For END_CKPT, the two table badges replace the usual page, change and prevLSN fields.

Phones show the recovery tables near the top during Analysis. Tap **Explain** above the playback controls for the current step.

## Start with one question

Will a commit survive if its log record is still in memory?

In **Basic recovery**, T1's commit is durable at LSN 60. Its page A still holds 100 on disk and 150 in memory. T2's update to B already reached disk. The WAL file also holds T2's first update to C at LSN 40, from 300 to 340. The log buffer holds two more records, T2's second update to C from 340 to 370 at LSN 70 and its commit request at LSN 80.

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

Select the **Transaction schedule** heading or press **S** for the [full schedule](transaction-schedule.png). Each row shows one operation in time order with its transaction, log position and current status. Reads create no log record. An ellipsis marks an edit in progress. After a crash, **Unlogged** marks an edit interrupted before append and **Lost** marks a buffered record that disappeared. The simulator retains this replay for learning. ARIES recovers using the surviving WAL, master record and data pages. The checkpoint boundaries span all transaction columns. The schedule omits cleanup records and recovery steps.

## Try replacing a cached page

The disk keeps all six pages A through F. The buffer pool can hold three cached copies. Page letters identify pages. The three memory frames can each hold any page. The frame number is shown in the page inspector.

1. On the first **Basic recovery** screen, choose D on disk and select **Read page D**. A is the least recently used page. Its cached value of 150 is newer than its disk value of 100. The write-ahead log already protects this change, so the simulator writes A to disk first.
2. D takes over frame 1. The disk still has all six pages, including A and D. Choose **Crash now**, then **Redo**. Redo can skip A at LSN 10 because its disk copy is now current.
3. For a different outcome, restart the scenario and read A first. This is a buffer hit. Reading D next replaces the clean copy of B without a disk write.

In [Buffer replacement](index.html#buffer), choose **Watch writes** to start with empty memory and read B, D, E and F. B leaves memory when F arrives. A read does not generate an update log record. This simulator uses least recently used (LRU) replacement for unpinned frames.

Mint badges on disk indicate pages with a cached copy. Gray badges indicate disk-only pages. The Cache column shows which frame holds each copy. In memory an amber dot identifies a dirty copy, and a mint dot marks a clean one.

## Follow the recovery tables

Select a transaction or dirty page to see lastLSN, UndoNxtLSN or recLSN and inspect the record that supplied it. The log follows the current operation. Use the arrows to browse a long log. During Undo, select a ToUndo number to find its transaction and position in the queue.

Try [Checkpoint](index.html#checkpoint) for a second example with three transactions. It points to BEGIN_CKPT at 60. T2 then changes C at 70. END_CKPT at 80 saves both tables. The buttons next to END_CKPT in the disk header show entries saved in this log record. Select the saved T2 entry to see lastLSN 70. The durable commit at 100 has already removed T2 from the live table. For a prepared transaction, use **Experiment** to crash at PREPARE 40. Use **Watch writes** to see the pointer change only after the checkpoint is durable.

## Explore

| Control | What it does |
| --- | --- |
| Space, Play or Pause | Start, pause or resume playback |
| Replay step or R | Repeat the current explanation without advancing |
| Watch LSN 40 | Edit C, copy lastLSN into prevLSN, then set pageLSN and lastLSN |
| Analysis → Next step × 3 | Follow the two transaction pointers and the dirty page entry at LSN 40 |
| See merge → | Jump to the checkpoint comparison during Analysis |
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

Try **Experiment** in Basic recovery. Set the crash point to LSN 20 and leave B on disk at 260. T1 has yet to commit, so A also goes back to its original value.

In **Checkpoint**, Analysis begins at LSN 60. Redo starts at LSN 20 because the checkpoint lists an older change to A that may still be missing.

In **Interrupted rollback**, follow T2's CLR at LSN 70. Redo can repeat that reversal. Analysis copies its UndoNxtLSN of 20. Undo visits T3 at 40 and T2 at 20, skipping the change already reversed. To try this yourself in Basic recovery, select **Crash again** right after the first CLR appears during Undo.

## Model and source

Each of the six preallocated pages holds one integer. The examples use exclusive writes. The X-latch display models the protected interval for a single update. The simulator does not run concurrent latch requests. During normal execution, the log buffer holds up to three records. A flush saves a batch in order. A dirty page eviction forces the log through that page's pageLSN before the write. A crash discards any records still buffered. Recovery records start at LSN 200 to keep them distinct from discarded entries in the replay. During recovery the simulator flushes each new record within the same step. Basic recovery captures both tables just after BEGIN_CKPT. The other checkpoint examples capture them just before END_CKPT. The analysis routine models a returned file by its page list. The simulator demonstrates the prepared state without simulating a distributed commit coordinator. The model leaves out page allocation, physical byte offsets, lock management, background writes during recovery and the post-restart checkpoint. Flushing all repaired pages is optional after ARIES recovery.

For further reading, see [UC Berkeley CS 186, Recovery](https://cs186berkeley.net/notes/note14/).

Run `npm ci`, `npm test` and `npm run build` from this directory to install dependencies, run the tests and rebuild the standalone simulator. The build embeds the licenses for Space Grotesk and IBM Plex Mono.

- `sim/analysis.js` implements the Figure 10 record rules, merge decisions and end-of-scan processing.
- `test/analysis.test.js` checks both merge rules, prepare and rollback, returned pages, and restart after CLRs.
- `sim/engine.js` generates the log, normal execution, recovery snapshots and restart branches.
- `sim/steps.js` derives the numbered explanations from the previous and current snapshots.
- `sim/motion.js` animates the linked records and page values independently of recovery state.
- `test/clr.test.js` checks both pointer sources, the transaction table updates, and crashes before and after a CLR reaches the WAL.
- `test/motion.test.js` checks how Redo speeds up, how a restart resets the pace and when page values change.
- `test/decisions.test.js` checks the running minimum, the Redo scan and skip conditions, and the next Undo choice after crashes.
- `test/steps.test.js` checks the explanations across scenarios, restarts, checkpoint publication and partial log flushes.
- `sim/board.js` renders the linked memory, disk and schedule tables and the expanded log view.
- `test/board.test.js` checks log placement, checkpoint and restart visibility, and the records discarded at each crash.
- `sim/index.html`, `sim/ui.js` and `sim/ui.css` provide the interface and explanations.
- `test/animation-audit.cjs` samples the browser animations during normal execution, restart and crashes after a CLR or END. To run this optional test with Chrome installed, run `npm install --no-save --package-lock=false playwright`, then `node test/animation-audit.cjs` after the build.
- `test/simulator.test.js` checks all 234 supported combinations of crash point, buffered records and disk versions, schedule order, log flushes, cache hits, clean and dirty evictions, disk coverage for every resident page, and second crashes during recovery for every configuration. The suite checks 5,325 normal execution steps and 6,999 restart steps across those configurations.
- `test/scenarios.test.js` compares the five default examples against hand-computed TT and DPT entries, Redo decisions, Undo order and final values.
