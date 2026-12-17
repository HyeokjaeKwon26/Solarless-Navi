import unittest
from catalog import acquisition, compare


class CatalogTest(unittest.TestCase):
    def test_publication_is_not_the_survey_date(self):
        self.assertIsNone(acquisition(b"<metadata><pubdate>20261201</pubdate></metadata>"))
        self.assertEqual(acquisition(b"<a><idinfo><timeperd><timeinfo><rngdates><enddate>20240522</enddate>"
                                     b"</rngdates></timeinfo></timeperd></idinfo></a>"), "2024-05-22")
        self.assertEqual(acquisition(b"<Time><TimePeriod><endPosition>2021-12-25</endPosition>"
                                     b"</TimePeriod></Time>"), "2021-12-25")

    def test_a_newer_file_needs_evidence(self):
        self.assertEqual(compare(2021, None), "unknown acquisition")
        self.assertEqual(compare(2021, 2019), "same or older")
        self.assertEqual(compare(2021, 2024), "review quality and license")
        self.assertEqual(compare(2021, 2024, licensed=True, classified=True, support=3, minimum=4),
                         "review quality and license")
        self.assertEqual(compare(2021, 2024, licensed=True, classified=True, support=5, minimum=4),
                         "eligible for paired QA")
