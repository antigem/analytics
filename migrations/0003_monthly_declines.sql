-- One aggregate for each UTC month with at least one reported decline.
-- No event rows, dates of individual choices or links to devices.
CREATE TABLE monthly_declines (
    month TEXT PRIMARY KEY NOT NULL CHECK (
        month GLOB '20[0-9][0-9]-[0-9][0-9]' AND substr(month, 6) BETWEEN '01' AND '12'
    ),
    count INTEGER NOT NULL CHECK (count > 0)
);
