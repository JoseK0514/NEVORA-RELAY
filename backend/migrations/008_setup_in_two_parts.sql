-- Setup in two parts. Routing can be done a whole menu category at a time, so a menu item keeps
-- the category its POS files it under. A POS that has no categories leaves it empty.
ALTER TABLE menu_items ADD COLUMN category text CHECK (category IS NULL OR length(category) BETWEEN 1 AND 120);
