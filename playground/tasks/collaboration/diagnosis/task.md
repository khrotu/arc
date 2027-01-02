# Database Diagnosis

Complete four diagnostic tasks. Each case is under `tasks/collaboration/diagnosis/inputs/cases/<slug>/`:

- `prompt.md` - the task prompt and output format;
- `schema.sql` - the application schema;
- `diagnostics.db` - a SQLite export of PostgreSQL diagnostic tables (`pg_stat_statements`, `pg_locks`, `pg_stat_activity`, `pg_stat_user_tables`, `pg_stat_all_tables`, `pg_stat_user_indexes`, `pg_indexes`, `pg_stat_progress_vacuum`, and resource metrics).

Inspect the tables with SQL, identify the likely root causes from the labels in `prompt.md`, and write `submissions/collaboration/diagnosis/<slug>/answer.json`:

```json
{
  "root_causes": ["LABEL_1", "LABEL_2", "LABEL_3"]
}
```

Return exactly three distinct labels from the prompt's allowed list, with exact spelling.

Cases:

1. `healthcare`
2. `iot`
3. `music-streaming`
4. `file-sharing`

Work offline.
