#include <stdio.h>
#include <stdlib.h>

typedef struct Node {
    int val;
    struct Node *next;
} Node;

Node *push(Node *head, int val) {
    Node *node = malloc(sizeof(Node));
    node->val = val;
    node->next = head;
    return node;
}

int main(void) {
    Node *head = NULL;
    for (int i = 1; i <= 4; i++) {
        head = push(head, i * 10);
    }
    while (head) {
        Node *next = head->next;
        printf("%d ", head->val);
        free(head);
        head = next;
    }
    return 0;
}
