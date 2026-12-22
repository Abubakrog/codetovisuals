#include <stdio.h>
#include <stdlib.h>

void fill(int *squares, int n) {
    for (int i = 0; i < n; i++) {
        squares[i] = i * i;
    }
}

int main(void) {
    int n = 6;
    int *squares = calloc(n, sizeof(int));
    fill(squares, n);
    int total = 0;
    for (int i = 0; i < n; i++) {
        total += squares[i];
    }
    printf("Total: %d\n", total);
    free(squares);
    return 0;
}
