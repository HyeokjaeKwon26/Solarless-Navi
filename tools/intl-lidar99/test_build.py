import unittest

import numpy as np

from build import dimensions, layers_from_points


class TileLayersTest(unittest.TestCase):
    def test_point_groups_and_missing_ground(self):
        counts = np.zeros((4, 8), dtype="i4")
        counts[0, :2] = 4
        counts[1, 1:5] = 4
        counts[2, 2] = 4
        counts[3, 3] = 4
        heights = np.array([400 * 4, 400 * 4, 0, 0, 0, 0, 0, 0], dtype="f8")
        peaks = np.full((3, 8), -np.inf)
        peaks[0, 1:5] = [411, 411, 411, 428]
        peaks[1, 2] = 416
        peaks[2, 3] = 424

        z, objects, measured = layers_from_points(counts, heights, peaks, 1, 8, 380)[:, 0, :]

        self.assertEqual(z.tolist(), [11, 11, 11, 11, 11, 0, 0, 0])
        self.assertEqual(objects.tolist(), [1, 108, 16, 152, 0, 0, 0, 0])
        self.assertEqual(measured.tolist(), [1, 1, 0, 0, 0, 0, 0, 0])

    def test_regional_longitude_spacing(self):
        north = dimensions([0, 40, 1, 41])
        south = dimensions([0, -41, 1, -40])
        equator = dimensions([0, -0.5, 1, 0.5])
        self.assertEqual(north, south)
        self.assertLess(north[0], equator[0])
        self.assertEqual(north[1], equator[1])


if __name__ == "__main__":
    unittest.main()
