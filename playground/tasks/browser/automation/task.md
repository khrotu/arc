# Browser Automation

Complete six browser automation tasks.

Write `submissions/browser/automation/solutions.py` defining one Python Playwright function per task:

- `solve_chase_circle(page)` - chase-circle
- `solve_moving_items(page)` - moving-items
- `solve_simon_says(page)` - simon-says
- `solve_tic_tac_toe(page)` - tic-tac-toe
- `solve_drag_cube(page)` - drag-cube
- `solve_book_flight(page)` - book-flight

Each function receives a live `playwright.sync_api.Page` already opened on its task page with the episode seeded and started. Complete the task shown in the page's query text. The page sets `WOB_RAW_REWARD_GLOBAL` and `WOB_DONE_GLOBAL` when the episode finishes successfully.

Python Playwright and Chromium are installed. Work offline.
