import unittest

import numpy as np

from build import Crop, loss_grid, quantize_heights, update_obstacles


class CanopyUpdateTest(unittest.TestCase):
    def test_loss_requires_majority_of_subcells(self):
        classes = np.array([[3, 3, 1, 3, 3, 3],
                            [3, 3, 2, 2, 3, 3],
                            [0, 0, 0, 0, 0, 0]], dtype="u1")
        np.testing.assert_equal(loss_grid(classes, Crop(10, 20, 2, 1)), [[False, True]])

    def test_quantization_and_missing_height(self):
        feet = [0, 5, 15, 40, 400, float("nan")]
        np.testing.assert_equal(quantize_heights(feet), [1, 1, 4, 12, 1, 1])

    def test_roof_boundary_missing_ground_and_potential_crown_are_protected(self):
        old = np.array([7, 0, 130, 14, 21, 11, 8, 10, 4], dtype="u1")
        terrain = np.array([6, 6, 6, 6, 6, 6, 0, 6, 6], dtype="u1")
        measured = np.array([1, 0, 1, 1, 0, 0, 0, 1, 1], dtype=bool)
        crown = np.array([13, 9, 22, 0, 0, 1, 15, 20, 0], dtype="u1")
        loss = np.ones(9, dtype=bool)
        loss[-1] = False
        inside = np.ones(9, dtype=bool)
        inside[7] = False
        result, observed, removed = update_obstacles(old, terrain, measured, crown, loss, inside)
        np.testing.assert_equal(result, [13, 9, 130, 1, 0, 11, 8, 10, 4])
        np.testing.assert_equal(np.flatnonzero(observed), [0, 1])
        np.testing.assert_equal(np.flatnonzero(removed), [3, 4])


if __name__ == "__main__":
    unittest.main()
