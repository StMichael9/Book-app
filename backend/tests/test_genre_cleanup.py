"""T94 rules R1-R4 (pure, no database). R5 and the first_year plumbing are in tests/data/test_retag_genres.py."""
from data.taxonomy import genres_for_subjects as genres


def test_r1_young_adult_wins_over_childrens():
    twilight = ["Young adult fiction", "Teenagers -- Fiction", "Children's stories", "Children's fiction", "Fiction"]
    assert "childrens" not in genres(twilight) and "young_adult" in genres(twilight)
    assert "childrens" in genres(["Children's stories", "Picture books"])            # without young adult it still counts


def test_r2_juvenile_alone_is_not_childrens_but_strong_aliases_still_are():
    odyssey = ["Odyssey", "Epic poetry, Greek", "Juvenile literature", "Juvenile works", "Trojan War -- Juvenile literature"]
    assert "childrens" not in genres(odyssey)
    assert "childrens" not in genres(["Juvenile literature"]) and "childrens" not in genres(["Juvenile fiction", "Juvenile works"])
    assert "childrens" in genres(["Picture books", "Juvenile literature"])
    for strong in ("Children's stories", "Bedtime stories", "Nursery rhymes", "Easy readers", "Stories in rhyme", "Children's literature"):
        assert "childrens" in genres([strong]), strong


def test_r3_no_history_on_fiction_but_historical_fiction_stays():
    anne = ["Orphans -- Fiction", "History", "Prince Edward Island -- History", "Fiction", "Canadian fiction"]
    assert "history" not in genres(anne)
    novel = ["Historical fiction", "History -- Fiction", "Fiction"]
    assert "historical_fiction" in genres(novel) and "history" not in genres(novel)
    assert genres(["History", "World War, 1939-1945", "Military history"])[0] == "history"      # nonfiction keeps it


def test_r4_classics_only_before_1980():
    subjects = ["Classic literature", "Fiction", "English fiction -- 19th century"]
    assert "classics" in genres(subjects) and "classics" in genres(subjects, first_year=1847)
    assert "classics" in genres(subjects, first_year=1979)
    assert "classics" not in genres(subjects, first_year=1980) and "classics" not in genres(subjects, first_year=2017)
