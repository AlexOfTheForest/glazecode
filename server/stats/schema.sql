-- One number per day, Glazecode version and name. Nothing about who sent it.
CREATE TABLE IF NOT EXISTS counts (
  day TEXT NOT NULL,
  version TEXT NOT NULL,
  name TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (day, version, name)
);

-- How many daily reports came in, so the counts can be read per report.
CREATE TABLE IF NOT EXISTS reports (
  day TEXT NOT NULL,
  version TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (day, version)
);
