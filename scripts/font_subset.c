#include <stdio.h>
#include <stdlib.h>
#include <hb-subset.h>
int main(int argc, char **argv) {
    if (argc < 4) return 1;
    hb_blob_t *blob = hb_blob_create_from_file_or_fail(argv[1]);
    if (!blob) return 1;
    hb_face_t *source = hb_face_create(blob, 0);
    hb_subset_input_t *input = hb_subset_input_create_or_fail();
    if (!input) return 1;
    for (int i = 3; i < argc; i++) {
        unsigned int first, last;
        if (sscanf(argv[i], "%x-%x", &first, &last) != 2) return 1;
        hb_set_add_range(hb_subset_input_unicode_set(input), first, last);
    }
    hb_face_t *subset = hb_subset_or_fail(source, input);
    if (!subset) return 1;
    hb_blob_t *output = hb_face_reference_blob(subset);
    unsigned int length;
    const char *data = hb_blob_get_data(output, &length);
    FILE *file = fopen(argv[2], "wb");
    return !(file && length && fwrite(data, 1, length, file) == length && fclose(file) == 0);
}
