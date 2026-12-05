from PIL import Image

from data.cover_colors import OPEN_LIBRARY_COVER, dominant_color


def solid(rgb, size=(60, 90)):
    return Image.new("RGB", size, rgb)


def test_a_one_colour_cover_gives_that_colour():
    assert dominant_color(solid((200, 40, 30))) == "#c8281e"


def test_a_white_cover_with_a_real_colour_block_picks_the_colour_not_the_paper():
    image = solid((250, 250, 250))
    image.paste(solid((30, 90, 160), (60, 30)), (0, 30))           # a third of the cover is blue
    color = dominant_color(image)
    r, g, b = int(color[1:3], 16), int(color[3:5], 16), int(color[5:7], 16)
    assert b > r and b > g


def test_white_cream_grey_and_black_covers_get_no_colour():
    for ground in ((252, 252, 252), (238, 232, 227), (128, 128, 128), (12, 12, 12)):
        assert dominant_color(solid(ground)) == ""


def test_a_cream_cover_with_a_small_real_colour_picks_the_colour():
    image = solid((238, 232, 227))
    image.paste(solid((180, 120, 40), (60, 12)), (0, 40))         # a gold title band, about 13% of the cover
    assert dominant_color(image) != ""


def test_only_open_library_cover_urls_are_read():
    assert OPEN_LIBRARY_COVER.match("https://covers.openlibrary.org/b/id/123-L.jpg")
    assert not OPEN_LIBRARY_COVER.match("https://example.com/b/id/123-L.jpg")
