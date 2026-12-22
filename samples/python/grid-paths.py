rows, cols = 4, 5
grid = [[0] * cols for _ in range(rows)]

for r in range(rows):
    for c in range(cols):
        if r == 0 or c == 0:
            grid[r][c] = 1
        else:
            grid[r][c] = grid[r - 1][c] + grid[r][c - 1]

print("Paths:", grid[rows - 1][cols - 1])
