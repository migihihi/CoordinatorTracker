-- The photo bucket accepts only JPEGs of up to 2 MB.
-- The app compresses every photo on the phone to a small JPEG (about 15 KB, well
-- under 100 KB), so real check-ins never come near this. It stops anyone using a
-- login to upload large or non-image files to the bucket.
update storage.buckets
set file_size_limit = 2097152,
    allowed_mime_types = array['image/jpeg']
where id = 'attendance-photos';
